import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { selectionIndex, wholeFolder, type SyncEntry, type SyncRule } from '@dory/shared/utils/knowledge-sync-selection';
import type { DBService } from '@dory/database';
import type { KnowledgeConnectorSnapshot } from '@dory/database/postgres/impl/knowledge';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
import { z } from 'zod';

const callbackPath = '/api/knowledge/connectors/drive/callback';
const scope = 'https://www.googleapis.com/auth/drive.readonly';
const folderMime = 'application/vnd.google-apps.folder';
const docMime = 'application/vnd.google-apps.document';
const fileId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const metadata = z.object({ id: fileId, name: z.string(), mimeType: z.string(), trashed: z.boolean().optional(), size: z.string().optional() });
const pageSchema = z.object({ files: z.array(metadata), nextPageToken: z.string().optional(), incompleteSearch: z.boolean().optional() });

function config() {
    const desktop = getRuntimeForServer() === 'desktop';
    // Installed apps are public clients. Never fall back to the Web application's credentials.
    const clientId = (desktop ? process.env.GOOGLE_DRIVE_DESKTOP_CLIENT_ID : process.env.GOOGLE_DRIVE_CLIENT_ID)?.trim();
    const clientSecret = (desktop ? process.env.GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET : process.env.GOOGLE_DRIVE_CLIENT_SECRET)?.trim();
    const redirectUri = desktop ? `http://127.0.0.1:${process.env.PORT || 3000}${callbackPath}` : process.env.GOOGLE_DRIVE_REDIRECT_URI?.trim();
    if (!clientId || !redirectUri || (!desktop && !clientSecret)) {
        throw new Error(desktop ? 'Google Drive desktop OAuth client is not configured.' : 'Google Drive web OAuth client is not configured.');
    }
    if (!desktop) {
        const url = URL.parse(redirectUri);
        const loopback = url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (!url || (!loopback && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash || url.pathname !== callbackPath)
            throw new Error('Google Drive web OAuth callback URL is invalid.');
    }
    if (Buffer.from(process.env.DS_SECRET_KEY || '', 'base64').length !== 32) throw new Error('Google Drive requires a persistent DS_SECRET_KEY.');
    return { clientId, clientSecret, redirectUri };
}

type DriveScope = { organizationId: string; knowledgeModelId: string; userId: string };

function driveSession() {
    return { id: randomBytes(32).toString('base64url'), expiresAt: new Date(Date.now() + 15 * 60_000) };
}

export async function resumeDriveAuthorization(db: Pick<DBService, 'knowledge'>, owner: DriveScope & { browserId: string | null }) {
    // Check before offering to open the browser, even on this device's first connection.
    config();
    if (!owner.browserId) return null;
    return db.knowledge.resumeDriveAuthorization({ ...owner, browserId: owner.browserId, ...driveSession() });
}

export async function beginDriveAuthorization(db: Pick<DBService, 'knowledge'>, owner: DriveScope & { browserId?: string }) {
    const { clientId, redirectUri } = config();
    const { id, expiresAt } = driveSession();
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    await db.knowledge.beginDriveAuthorization({ ...owner, id, state, verifier, expiresAt });
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        state,
        scope,
        access_type: 'offline',
        prompt: 'consent',
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return { id, url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params };
}

export class DriveGrantRevoked extends Error {}

async function exchange(params: Record<string, string>) {
    const { clientId, clientSecret } = config();
    const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({ ...params, client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
        const problem = await response.json().catch(() => null);
        if (params.grant_type === 'refresh_token' && problem?.error === 'invalid_grant')
            throw new DriveGrantRevoked('Google access has expired or been revoked. Reauthorize this connection.');
        throw new Error('Google authorization failed. Check the account grant and OAuth configuration.');
    }
    return z.object({ access_token: z.string(), refresh_token: z.string().optional() }).parse(await response.json());
}

export async function finishDriveAuthorization(db: Pick<DBService, 'knowledge'>, state: string, code: string | null) {
    const session = await db.knowledge.claimDriveCallback(state);
    try {
        if (!code) throw new Error('Google authorization was cancelled.');
        const tokens = await exchange({ grant_type: 'authorization_code', code, code_verifier: session.verifier, redirect_uri: config().redirectUri });
        if (!tokens.refresh_token) throw new Error('Google did not grant offline access. Reauthorize the account.');
        await db.knowledge.finishDriveCallback(session.id, await encrypt(tokens.refresh_token));
    } catch (error) {
        await db.knowledge.finishDriveCallback(session.id, null);
        throw error;
    }
}

export async function driveAccess(encrypted: string) {
    return (await exchange({ grant_type: 'refresh_token', refresh_token: await decrypt(encrypted) })).access_token;
}

export async function drivePickerAccess(db: Pick<DBService, 'knowledge'>, owner: DriveScope & { id: string }, legacyBrowserId?: () => Promise<string>) {
    const session = await db.knowledge.getDriveAuthorization(owner);
    if (!session.refreshTokenEncrypted) throw new Error('Authorize Google Drive first.');
    try {
        const access = await driveAccess(session.refreshTokenEncrypted);
        if (!session.browserId && legacyBrowserId) await db.knowledge.rememberLegacyDriveAuthorization(session, await legacyBrowserId());
        return access;
    } catch (error) {
        if (error instanceof DriveGrantRevoked) await db.knowledge.forgetRevokedDriveGrant(session);
        throw error;
    }
}

class DriveItemMissing extends Error {}

async function driveFetch(token: string, path: string, params: Record<string, string>) {
    const response = await fetch('https://www.googleapis.com/drive/v3/files' + path + '?' + new URLSearchParams(params), {
        headers: { Authorization: 'Bearer ' + token },
        cache: 'no-store',
        signal: AbortSignal.timeout(60000),
    }).catch((cause: unknown) => {
        throw new Error('Dory could not reach the Google Drive API (www.googleapis.com). Check the server’s network connection and retry.', { cause });
    });
    if (!response.ok) {
        if (response.status === 404) throw new DriveItemMissing('Google Drive item is unavailable.');
        if (response.status === 403) {
            const body = await response.json().catch(() => null);
            if (body?.error?.details?.some((detail: { reason?: string }) => detail?.reason === 'SERVICE_DISABLED'))
                throw new Error('Enable the Google Drive API in the OAuth client’s Google Cloud project, then retry.');
        }
        throw new Error(`Google Drive request failed (${response.status}). Check access to the selected folder.`);
    }
    return response;
}

export async function getDriveFolder(token: string, id: string) {
    const result = metadata.parse(await (await driveFetch(token, '/' + fileId.parse(id), { fields: 'id,name,mimeType,trashed', supportsAllDrives: 'true' })).json());
    if (result.trashed || result.mimeType !== folderMime) throw new Error('The selected Google Drive folder is unavailable.');
    return result;
}

async function* children(token: string, parent: string, onlyFolders = false) {
    let cursor = '';
    const seen = new Set<string>();
    do {
        if (seen.has(cursor)) throw new Error('Google Drive returned an incomplete listing.');
        seen.add(cursor);
        const q = `'${fileId.parse(parent)}' in parents and trashed = false` + (onlyFolders ? ` and mimeType = '${folderMime}'` : '');
        const response = await driveFetch(token, '', {
            q,
            pageSize: '1000',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
            fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,size)',
            ...(cursor ? { pageToken: cursor } : {}),
        });
        const result = pageSchema.parse(await response.json());
        if (result.incompleteSearch) throw new Error('Google Drive returned an incomplete listing.');
        yield* result.files;
        cursor = result.nextPageToken ?? '';
    } while (cursor);
}

export async function listDriveFolders(token: string, parent: string) {
    const folders = [];
    for await (const { id, name } of children(token, parent, true)) folders.push({ id, name });
    return folders.sort((a, b) => a.name.localeCompare(b.name));
}

function driveKind(item: z.infer<typeof metadata>): SyncEntry['kind'] | null {
    if (item.mimeType === folderMime) return 'folder';
    if (item.mimeType === docMime || (!item.mimeType.startsWith('application/vnd.google-apps.') && (/\.(md|markdown)$/i.test(item.name) || item.mimeType === 'text/markdown')))
        return 'file';
    return null;
}

export async function listDriveEntries(token: string, parent: string) {
    const entries: SyncEntry[] = [];
    for await (const item of children(token, parent)) {
        const kind = driveKind(item);
        if (kind) entries.push({ id: item.id, name: item.name, kind });
    }
    return entries;
}

// Resolve positive and negative rules against current Drive ancestry. A moved ID
// follows its document within this root, but can never expand the root's scope.
export async function resolveDriveSelection(token: string, rootId: string, rules: SyncRule[], saving = false) {
    const info = metadata.extend({ parents: z.array(fileId).optional() });
    const cache = new Map<string, Promise<z.infer<typeof info>>>();
    function inspect(id: string) {
        let request = cache.get(id);
        if (!request) {
            request = driveFetch(token, '/' + fileId.parse(id), { fields: 'id,name,mimeType,parents,trashed', supportsAllDrives: 'true' }).then(async response =>
                info.parse(await response.json()),
            );
            cache.set(id, request);
        }
        return request;
    }
    async function resolve(rule: SyncRule) {
        if (!rule.id) return rule;
        try {
            const item = await inspect(rule.id);
            let parent = item.parents?.[0];
            const ancestors: string[] = [];
            while (parent && parent !== rootId) {
                if (ancestors.includes(parent) || ancestors.length >= 256) throw new Error('Invalid Drive folder ancestry.');
                ancestors.unshift(parent);
                const folder = await inspect(parent);
                parent = folder.trashed ? undefined : folder.parents?.[0];
            }
            if (parent === rootId && !item.trashed && driveKind(item) === rule.kind) {
                return { ...rule, ancestors: ['', ...ancestors] };
            }
        } catch (error) {
            if (!(error instanceof DriveItemMissing)) throw error;
        }
        if (saving) throw new Error('A selected Drive item is no longer available in this folder. Reopen the picker.');
        return null;
    }
    const resolved: SyncRule[] = [];
    for (let start = 0; start < rules.length; start += 8) {
        const batch = await Promise.all(rules.slice(start, start + 8).map(resolve));
        for (const rule of batch) if (rule) resolved.push(rule);
    }
    return resolved;
}

async function readMarkdown(response: Response, remainingBytes: number) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Google Drive returned an incomplete document.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > remainingBytes || size > 10_000_000) {
                await reader.cancel();
                throw new Error('Google Drive folder exceeds the sync limit.');
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    return { contentText: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), size };
}

export async function readDriveSnapshot(encrypted: string, folderId: string, rules?: SyncRule[] | null): Promise<KnowledgeConnectorSnapshot> {
    const token = await driveAccess(encrypted);
    const root = await getDriveFolder(token, folderId);
    const selected = selectionIndex(rules ? await resolveDriveSelection(token, root.id, rules) : wholeFolder);
    const queue: { id: string; trail: { id: string; name: string }[] }[] = [{ id: root.id, trail: [] }];
    const seen = new Set<string>();
    const files: KnowledgeConnectorSnapshot['files'] = [];
    const folders: NonNullable<KnowledgeConnectorSnapshot['folders']> = [];
    let total = 0;
    for (const folder of queue) {
        if (seen.has(folder.id)) throw new Error('Google Drive folder listing changed. Retry synchronization.');
        seen.add(folder.id);
        const ancestors = ['', ...folder.trail.map(part => part.id)];
        for await (const item of children(token, folder.id)) {
            const included = selected.included(item.id, ancestors, item.mimeType === folderMime ? 'folder' : 'file');
            if (!included && !(item.mimeType === folderMime && selected.includedBranches.has(item.id))) continue;
            if (item.mimeType === folderMime) {
                if (folders.length >= 10000) throw new Error('Folder exceeds the 10,000 directory limit.');
                folders.push({ id: item.id, name: item.name, parent: folder.id === root.id ? '' : folder.id });
                queue.push({ id: item.id, trail: [...folder.trail, { id: item.id, name: item.name }] });
                continue;
            }
            const doc = item.mimeType === docMime;
            if (driveKind(item) !== 'file') continue;
            if (Number(item.size) > 10_000_000 || files.length >= 5000) throw new Error('Google Drive folder exceeds the sync limit.');
            const response = doc
                ? await driveFetch(token, '/' + item.id + '/export', { mimeType: 'text/markdown' })
                : await driveFetch(token, '/' + item.id, { alt: 'media', supportsAllDrives: 'true' });
            const { contentText, size } = await readMarkdown(response, 50_000_000 - total);
            total += size;
            files.push({
                path: item.id,
                title: item.name,
                format: 'markdown',
                contentText,
                sha: createHash('sha256').update(contentText).digest('hex'),
                folderTrail: folder.trail,
                sourceUrl: doc ? 'https://docs.google.com/document/d/' + item.id + '/edit' : 'https://drive.google.com/open?id=' + item.id,
            });
        }
    }
    return { files, folders, rootName: root.name };
}
