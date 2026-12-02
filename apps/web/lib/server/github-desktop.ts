import 'server-only';

import { randomBytes } from 'node:crypto';
import type { DBService } from '@dory/database';
import type { KnowledgeConnector } from '@dory/database/postgres/schemas';
import { getDesktopProtocolSchemeForServer, getRuntimeForServer } from '@dory/shared/runtime';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
import { z } from 'zod';
import { desktopGitHubVerifier, signGitHubConnectorState, verifyGitHubConnectorState, type GitHubConnectorState } from './github-app';
import { brokerPath, desktopTokens, pkceChallenge } from './github-desktop-broker';
import { listGitHubRepositories, type GitHubClientOptions } from './github-connector';

type KnowledgeDB = Pick<DBService, 'knowledge'>;

function cloudEndpoint() {
    if (getRuntimeForServer() !== 'desktop') throw new Error('Desktop GitHub authorization is only available in Dory Desktop.');
    const base = process.env.DORY_GITHUB_BROKER_URL?.trim() || 'https://beta-app.getdory.dev';
    const url = new URL(brokerPath, base);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('A secure cloud endpoint is required.');
    return url;
}

export async function desktopBrokerAvailable() {
    const url = cloudEndpoint();
    url.searchParams.set('capabilities', '1');
    try {
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000), redirect: 'error' });
        return response.ok && (await response.json()).configured === true;
    } catch {
        return false;
    }
}

export function desktopInstallationUrl(scope: Pick<GitHubConnectorState, 'organizationId' | 'knowledgeModelId' | 'userId'>, referer?: string | null) {
    const fallback = '/' + encodeURIComponent(scope.organizationId) + '/knowledge/' + encodeURIComponent(scope.knowledgeModelId);
    const path = referer ? new URL(referer).pathname : fallback;
    const returnPath = /^\/[\w%-]+\/knowledge\/[\w%-]+$/.test(path) && path.endsWith('/' + encodeURIComponent(scope.knowledgeModelId)) ? path : fallback;
    const ticket = signGitHubConnectorState({ ...scope, returnPath, desktopNonce: randomBytes(32).toString('hex') });
    const url = cloudEndpoint();
    url.search = new URLSearchParams({ ticket, challenge: pkceChallenge(desktopGitHubVerifier(ticket)), scheme: getDesktopProtocolSchemeForServer() }).toString();
    return url.href;
}

async function cloudExchange(body: Record<string, string>) {
    const resp = await fetch(cloudEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(25000),
    });
    if (!resp.ok) throw new Error('GitHub authorization failed. Reconnect GitHub in Dory.');
    return z.object({ installationId: z.string().regex(/^\d+$/).optional(), tokens: desktopTokens }).parse(await resp.json());
}

export async function finishDesktopGitHub(db: KnowledgeDB, req: Request, account: { userId: string; organizationId: string }) {
    if (getRuntimeForServer() !== 'desktop') throw new Error('Open the desktop app to complete authorization.');
    const params = new URL(req.url).searchParams;
    const ticket = params.get('ticket') ?? '';
    const scope = verifyGitHubConnectorState(ticket);
    if (!scope.desktopNonce || scope.desktopGrantId || scope.installationId || scope.userId !== account.userId || scope.organizationId !== account.organizationId)
        throw new Error('Invalid desktop GitHub session.');
    const { installationId, tokens } = await cloudExchange({
        type: 'exchange',
        verifier: desktopGitHubVerifier(ticket),
        state: params.get('state') ?? '',
        code: params.get('code') ?? '',
    });
    if (!installationId) throw new Error('Missing GitHub installation.');
    const { organizationId, knowledgeModelId, userId, returnPath } = scope;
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
        githubConnectionState: signGitHubConnectorState({ organizationId, knowledgeModelId, userId, returnPath, installationId, desktopGrantId: scope.desktopNonce }),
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

export async function connectorAccess(db: KnowledgeDB, connector: KnowledgeConnector) {
    if (getRuntimeForServer() !== 'desktop') return undefined;
    const access = await db.knowledge.githubGrants.connectorAccess(connector.id, async encrypted => {
        const credentials = desktopTokens.parse(JSON.parse(await decrypt(encrypted)));
        if (credentials.expiresAt === null || credentials.expiresAt > Date.now() + 120_000) return { token: credentials.token };
        if (!credentials.refresh) throw new Error('GitHub authorization expired. Reconnect GitHub in Dory.');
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
