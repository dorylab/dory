import 'server-only';

import type { DBService } from '@dory/database';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
import { refreshMaintenance } from './maintenance';
import { NotionApiError, readNotionWorkspace, type NotionClientOptions } from './notion-client';

type Store = Pick<DBService, 'knowledge'>;

export function notionConfigured() {
    const runtime = getRuntimeForServer() ?? 'web';
    return ['web', 'docker', 'desktop'].includes(runtime) && Buffer.from(process.env.DS_SECRET_KEY ?? '', 'base64').length === 32;
}

export function assertNotionAdmin(ctx: { access: { permissions: { knowledge: { manage: boolean } } } }) {
    if (!ctx.access.permissions.knowledge.manage) throw Object.assign(new Error('Knowledge management permission is required.'), { status: 403 });
}

function assertConfigured() {
    if (!notionConfigured()) throw new Error('A persistent 32-byte DS_SECRET_KEY is required to use Notion.');
}

export async function saveNotionToken(db: Store, input: { organizationId: string; token: string; replacement?: { id: string; version: number } }, options?: NotionClientOptions) {
    assertConfigured();
    const workspace = await readNotionWorkspace(input.token, options);
    return db.knowledge.notion.saveCredential({
        organizationId: input.organizationId,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        tokenEncrypted: await encrypt(input.token),
        replacement: input.replacement,
    });
}

export async function withNotionAccess<T>(db: Store, organizationId: string, credentialId: string, read: (token: string, version: number) => Promise<T>) {
    assertConfigured();
    const store = db.knowledge.notion;
    const credential = await store.getCredential(organizationId, credentialId);
    if (credential.status !== 'active') throw new Error('Update the Notion integration token to resume synchronization.');
    try {
        return await read(await decrypt(credential.tokenEncrypted), credential.version);
    } catch (error) {
        if (error instanceof NotionApiError && error.unauthorized) {
            await store.invalidateCredential(organizationId, credentialId, credential.version);
            refreshMaintenance('knowledge');
        }
        throw error;
    }
}
