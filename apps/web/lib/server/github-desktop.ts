import 'server-only';

import { randomBytes } from 'node:crypto';
import type { DBService } from '@dory/database';
import type { KnowledgeConnector } from '@dory/database/postgres/schemas';
import { getDesktopProtocolSchemeForServer, getRuntimeForServer } from '@dory/shared/runtime';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
import { z } from 'zod';
import { getCloudApiBaseUrl } from '../cloud/url';
import { desktopGitHubVerifier, signGitHubConnectorState, verifyGitHubConnectorState, type GitHubConnectorState } from './github-app';
import { brokerPath, desktopTokens, pkceChallenge } from './github-desktop-broker';
import { gitHubCatalogue, listGitHubRepositories, type GitHubClientOptions } from './github-connector';

type KnowledgeDB = Pick<DBService, 'knowledge'>;
type DesktopScope = Pick<GitHubConnectorState, 'organizationId' | 'knowledgeModelId' | 'userId' | 'desktopReconnect'>;
const storedTokens = desktopTokens.extend({ brokerOrigin: z.string().optional() });

function cloudEndpoint() {
    if (getRuntimeForServer() !== 'desktop') throw new Error('Desktop GitHub authorization is only available in Dory Desktop.');
    const base = process.env.DORY_GITHUB_BROKER_URL?.trim() || getCloudApiBaseUrl();
    if (!base) throw new Error('A secure cloud endpoint is required.');
    const url = new URL(brokerPath, base);
    const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== 'https:' && !loopback)) throw new Error('A secure cloud endpoint is required.');
    return url;
}

export async function desktopBrokerStatus(): Promise<'available' | 'not_configured' | 'unreachable'> {
    try {
        const url = cloudEndpoint();
        url.searchParams.set('capabilities', '1');
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000), redirect: 'error' });
        if (!response.ok) return 'unreachable';
        const { configured } = z.object({ configured: z.boolean() }).parse(await response.json());
        return configured ? 'available' : 'not_configured';
    } catch {
        return 'unreachable';
    }
}

export function desktopInstallationUrl(scope: DesktopScope, referer?: string | null) {
    const fallback = '/' + encodeURIComponent(scope.organizationId) + '/knowledge/' + encodeURIComponent(scope.knowledgeModelId);
    const path = referer ? new URL(referer).pathname : fallback;
    const returnPath = /^\/[\w%-]+\/knowledge\/[\w%-]+$/.test(path) && path.endsWith('/' + encodeURIComponent(scope.knowledgeModelId)) ? path : fallback;
    const url = cloudEndpoint();
    const ticket = signGitHubConnectorState({ ...scope, returnPath, desktopBrokerOrigin: url.origin, desktopNonce: randomBytes(32).toString('hex') });
    url.search = new URLSearchParams({ ticket, challenge: pkceChallenge(desktopGitHubVerifier(ticket)), scheme: getDesktopProtocolSchemeForServer() }).toString();
    return url.href;
}

async function cloudExchange(body: Record<string, string>) {
    const endpoint = cloudEndpoint();
    const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(25000),
    });
    if (!resp.ok) throw new Error('GitHub authorization failed. Reconnect GitHub in Dory.');
    const { installationId, tokens } = z.object({ installationId: z.string().regex(/^\d+$/).optional(), tokens: desktopTokens }).parse(await resp.json());
    return { installationId, tokens: { ...tokens, brokerOrigin: endpoint.origin } };
}

export async function finishDesktopGitHub(db: KnowledgeDB, req: Request, account: { userId: string; organizationId: string }) {
    if (getRuntimeForServer() !== 'desktop') throw new Error('Open the desktop app to complete authorization.');
    const params = new URL(req.url).searchParams;
    const ticket = params.get('ticket') ?? '';
    const scope = verifyGitHubConnectorState(ticket);
    if (
        !scope.desktopNonce ||
        scope.desktopGrantId ||
        scope.installationId ||
        scope.desktopBrokerOrigin !== cloudEndpoint().origin ||
        scope.userId !== account.userId ||
        scope.organizationId !== account.organizationId
    )
        throw new Error('Invalid desktop GitHub session.');
    const { installationId, tokens } = await cloudExchange({
        type: 'exchange',
        verifier: desktopGitHubVerifier(ticket),
        state: params.get('state') ?? '',
        code: params.get('code') ?? '',
    });
    if (!installationId) throw new Error('Missing GitHub installation.');
    const { organizationId, knowledgeModelId, userId, returnPath, desktopReconnect } = scope;
    await db.knowledge.getModel({ organizationId, knowledgeModelId });
    await db.knowledge.githubGrants.storePicker({
        id: scope.desktopNonce,
        knowledgeModelId,
        userId,
        installationId,
        tokensEncrypted: await encrypt(JSON.stringify(tokens)),
        pickerExpiresAt: new Date(Date.now() + 15 * 60_000),
    });
    const url = new URL(returnPath, req.url);
    url.search = new URLSearchParams({
        tab: 'sources',
        githubInstallationId: installationId,
        githubConnectionState: signGitHubConnectorState({
            organizationId,
            knowledgeModelId,
            userId,
            returnPath,
            installationId,
            desktopGrantId: scope.desktopNonce,
            desktopReconnect,
        }),
    }).toString();
    return url;
}

function userOptions(token: string): GitHubClientOptions {
    return { userAccess: true, tokenProvider: async () => ({ token }) };
}

export async function pickerAccess(db: KnowledgeDB, state: GitHubConnectorState) {
    if (!state.desktopGrantId) return undefined;
    if (getRuntimeForServer() !== 'desktop' || !state.installationId) throw new Error('Invalid desktop GitHub session.');
    const encrypted = await db.knowledge.githubGrants.picker(state.desktopGrantId, state.knowledgeModelId, state.userId, state.installationId);
    return userOptions(desktopTokens.parse(JSON.parse(await decrypt(encrypted))).token);
}

export async function desktopReconnectTarget(db: KnowledgeDB, scope: DesktopScope) {
    const target = scope.desktopReconnect;
    if (!target || getRuntimeForServer() !== 'desktop') throw new Error('Invalid GitHub connection session.');
    const connector = await db.knowledge.getConnector({ organizationId: scope.organizationId, connectorId: target.connectorId });
    if (
        connector.provider !== 'github' ||
        connector.createdBy !== scope.userId ||
        connector.knowledgeModelId !== scope.knowledgeModelId ||
        connector.configRevision !== target.revision ||
        !connector.repositoryId
    ) {
        throw new Error('Connector selection changed or is unavailable. Reopen the picker.');
    }
    return connector;
}

export async function desktopReconnectRepository(db: KnowledgeDB, state: GitHubConnectorState) {
    const connector = await desktopReconnectTarget(db, state);
    const options = await pickerAccess(db, state);
    if (!options || !state.installationId) throw new Error('Invalid GitHub connection session.');
    const repository = (await listGitHubRepositories(state.installationId, options)).find(item => item.id === connector.repositoryId);
    if (!repository) throw new Error('The selected repository is not available to this GitHub App installation.');
    return { connector, repository, options };
}

export async function reconnectDesktopGitHub(db: KnowledgeDB, state: GitHubConnectorState) {
    if (!state.desktopGrantId || !state.installationId) throw new Error('Invalid GitHub connection session.');
    const { connector, repository, options } = await desktopReconnectRepository(db, state);
    // Check Contents access and the saved root before replacing the previous grant.
    await gitHubCatalogue(state.installationId, repository.fullName, repository.defaultBranch, connector.rootPath, options);
    return db.knowledge.githubGrants.reconnect({
        connectorId: connector.id,
        revision: connector.configRevision,
        organizationId: state.organizationId,
        knowledgeModelId: state.knowledgeModelId,
        userId: state.userId,
        grantId: state.desktopGrantId,
        installationId: state.installationId,
        repositoryId: repository.id,
        repositoryFullName: repository.fullName,
        defaultBranch: repository.defaultBranch,
    });
}

export async function connectorAccess(db: KnowledgeDB, connector: KnowledgeConnector) {
    if (getRuntimeForServer() !== 'desktop') return undefined;
    const access = await db.knowledge.githubGrants.connectorAccess(connector.id, async encrypted => {
        const credentials = storedTokens.parse(JSON.parse(await decrypt(encrypted)));
        // Legacy desktop grants have no origin. Never forward an unbound refresh grant to a different service.
        if (credentials.brokerOrigin && credentials.brokerOrigin !== cloudEndpoint().origin) throw new Error('Reconnect the knowledge connector before syncing.');
        if (credentials.expiresAt === null || credentials.expiresAt > Date.now() + 120_000) return { token: credentials.token };
        if (!credentials.refresh || !credentials.brokerOrigin) throw new Error('Reconnect the knowledge connector before syncing.');
        const { tokens } = await cloudExchange({ type: 'refresh', refresh: credentials.refresh });
        return { token: tokens.token, replacement: await encrypt(JSON.stringify(tokens)) };
    });
    if (!access) return undefined;
    const options = userOptions(access);
    const repositories = connector.installationId ? await listGitHubRepositories(connector.installationId, options) : [];
    if (!repositories.some(repo => repo.id === connector.repositoryId && repo.fullName.toLowerCase() === connector.repositoryFullName?.toLowerCase())) {
        throw new Error('The selected repository is no longer available to this GitHub App installation.');
    }
    return options;
}
