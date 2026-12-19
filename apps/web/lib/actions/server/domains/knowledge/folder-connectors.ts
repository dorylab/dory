import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathAncestors, selectionIndex, wholeFolder } from '@dory/shared/utils/knowledge-sync-selection';
import { syncSelectionSchema, syncRuleSchema, syncEntrySchema } from './shared';
import { cookies } from 'next/headers';
import { z } from 'zod';

import { defineWebAction } from '../../define-web-action';
import { writeKnowledge } from '../../policies';
import {
    beginDriveAuthorization,
    drivePickerAccess,
    getDriveFolder,
    listDriveFolders,
    listDriveEntries,
    resolveDriveSelection,
    resumeDriveAuthorization,
} from '@/lib/server/google-drive';
import { getKnowledgeConnectorSyncRunner } from '@/lib/server/knowledge-connector-sync';

const model = z.object({ knowledgeModelId: z.string().min(1) });
const session = model.extend({ id: z.string().min(1) });
const folder = session.extend({ folderId: z.string().regex(/^[A-Za-z0-9_-]+$/) });
const folderInfo = z.object({ id: z.string(), name: z.string() });
const common = {
    domain: 'knowledge' as const,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'] as ['user'],
    audit: { allowInputFields: ['knowledgeModelId'] },
};
const command = { ...common, kind: 'command', risk: 'write', requiresConfirmation: false } as const;
const query = { ...common, kind: 'query', risk: 'read' } as const;

const driveBrowserCookie = 'dory_drive_browser';

function driveBrowserId(): Promise<string | null>;
function driveBrowserId(options: { secure: boolean }): Promise<string>;
async function driveBrowserId(options?: { secure: boolean }) {
    const jar = await cookies();
    let key = jar.get(driveBrowserCookie)?.value;
    if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) {
        if (!options) return null;
        key = randomBytes(32).toString('base64url');
        jar.set(driveBrowserCookie, key, { httpOnly: true, sameSite: 'strict', secure: options.secure, path: '/api/actions', maxAge: 365 * 24 * 3600 });
    }
    return createHash('sha256').update(key).digest('hex');
}

export const folderConnectorActions = [
    defineWebAction({
        ...command,
        id: 'knowledge.syncLocalFolder',
        inputSchema: model.extend({
            connectorId: z.string().optional(),
            revision: z.number().int().nonnegative().optional(),
            name: z.string().min(1).max(255),
            syncSelection: syncSelectionSchema.optional(),
            directories: z
                .array(
                    z
                        .string()
                        .min(1)
                        .max(4000)
                        .refine(path => path.split('/').every(part => part && part !== '.' && part !== '..')),
                )
                .max(10000)
                .optional(),
            files: z
                .array(
                    z.object({
                        path: z
                            .string()
                            .min(1)
                            .max(4000)
                            .refine(path => /\.(md|markdown)$/i.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..') && !path.includes('\0')),
                        contentText: z.string().max(10_000_000),
                    }),
                )
                .max(5000),
        }),
        outputSchema: z.object({ id: z.string() }),
        handler: async (ctx, input) => {
            const db = ctx.services.db.knowledge;
            await db.getModel({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId });
            const connector = input.connectorId ? await db.getConnector({ organizationId: ctx.organizationId, connectorId: input.connectorId }) : null;
            if (
                connector &&
                (connector.provider !== 'local' || connector.knowledgeModelId !== input.knowledgeModelId || connector.displayName !== input.name || input.revision === undefined)
            )
                throw new Error('Select the original folder for this connection.');
            const id = connector?.id ?? 'kc_' + randomUUID();
            let bytes = 0;
            const selection = input.syncSelection ?? connector?.syncSelection;
            const rules = selection?.map(rule => {
                if (
                    rule.id &&
                    (rule.id.includes('\0') ||
                        rule.id.split('/').some(part => !part || part === '.' || part === '..') ||
                        (rule.kind === 'file' && !/\.(md|markdown)$/i.test(rule.id)))
                )
                    throw new Error('Invalid local selection.');
                return { ...rule, ancestors: pathAncestors(rule.id) };
            });
            const index = rules && selectionIndex(rules);
            const files = input.files
                .filter(file => !index || index.included(file.path, pathAncestors(file.path), 'file'))
                .map(file => {
                    bytes += Buffer.byteLength(file.contentText);
                    if (bytes > 50_000_000) throw new Error('Folder exceeds the 50 MB sync limit.');
                    return { ...file, format: 'markdown' as const, title: file.path.split('/').pop()!, sha: createHash('sha256').update(file.contentText).digest('hex') };
                });
            await db.applyConnectorSnapshot({
                connectorId: id,
                files,
                localSelection: rules,
                folders: input.directories
                    ?.filter(path => !index || index.included(path, pathAncestors(path), 'folder') || index.includedBranches.has(path))
                    .map(path => {
                        const last = path.lastIndexOf('/');
                        return { id: path, parent: last === -1 ? '' : path.slice(0, last), name: path.slice(last + 1) };
                    }),
                configRevision: input.revision,
                newLocal: connector ? undefined : { organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId, displayName: input.name, createdBy: ctx.userId },
            });
            return { id };
        },
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.beginDriveAuthorization',
        inputSchema: model,
        outputSchema: z.object({ id: z.string(), url: z.string() }),
        handler: async (ctx, input) => {
            const browserId = await driveBrowserId({ secure: ctx.services.req?.nextUrl.protocol === 'https:' });
            return beginDriveAuthorization(ctx.services.db, { ...input, organizationId: ctx.organizationId, userId: ctx.userId, browserId });
        },
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.resumeDriveAuthorization',
        inputSchema: model.extend({ reauthorize: z.boolean().optional() }),
        outputSchema: z.object({ id: z.string().nullable() }),
        handler: async (ctx, input) => {
            const id = await resumeDriveAuthorization(ctx.services.db, {
                knowledgeModelId: input.knowledgeModelId,
                organizationId: ctx.organizationId,
                userId: ctx.userId,
                browserId: input.reauthorize ? null : await driveBrowserId(),
            });
            return { id };
        },
    }),
    defineWebAction({
        ...query,
        id: 'knowledge.driveAuthorizationStatus',
        inputSchema: session,
        outputSchema: z.object({ status: z.enum(['pending', 'ready', 'cancelled']) }),
        handler: async (ctx, input) => {
            const row = await ctx.services.db.knowledge.getDriveAuthorization({ ...input, organizationId: ctx.organizationId, userId: ctx.userId });
            return { status: row.refreshTokenEncrypted ? 'ready' : row.verifier === '' ? 'cancelled' : 'pending' };
        },
    }),
    defineWebAction({
        ...query,
        id: 'knowledge.listDriveFolders',
        inputSchema: folder,
        outputSchema: z.object({ folders: z.array(folderInfo) }),
        handler: async (ctx, input) => {
            const access = await drivePickerAccess(ctx.services.db, { ...input, organizationId: ctx.organizationId, userId: ctx.userId }, () =>
                driveBrowserId({ secure: ctx.services.req?.nextUrl.protocol === 'https:' }),
            );
            return { folders: await listDriveFolders(access, input.folderId) };
        },
    }),
    defineWebAction({
        ...query,
        id: 'knowledge.getDriveSelection',
        inputSchema: session.extend({ connectorId: z.string().min(1) }),
        outputSchema: z.object({ rules: z.array(syncRuleSchema) }),
        handler: async (ctx, input) => {
            const c = await ctx.services.db.knowledge.getConnector({ organizationId: ctx.organizationId, connectorId: input.connectorId });
            if (c.provider !== 'drive' || !c.driveFolderId || c.knowledgeModelId !== input.knowledgeModelId || c.driveAuthorizedBy !== ctx.userId)
                throw new Error('Drive selection unavailable.');
            const token = await drivePickerAccess(ctx.services.db, { ...input, organizationId: ctx.organizationId, userId: ctx.userId });
            await getDriveFolder(token, c.driveFolderId);
            return { rules: c.syncSelection ? await resolveDriveSelection(token, c.driveFolderId, c.syncSelection) : wholeFolder };
        },
    }),
    defineWebAction({
        ...query,
        id: 'knowledge.listDriveEntries',
        inputSchema: folder,
        outputSchema: z.object({ entries: z.array(syncEntrySchema) }),
        handler: async (ctx, input) => {
            const token = await drivePickerAccess(ctx.services.db, { ...input, organizationId: ctx.organizationId, userId: ctx.userId }, () =>
                driveBrowserId({ secure: ctx.services.req?.nextUrl.protocol === 'https:' }),
            );
            return { entries: await listDriveEntries(token, input.folderId) };
        },
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.connectDriveFolder',
        inputSchema: folder.extend({ connectorId: z.string().optional(), revision: z.number().int().nonnegative().optional(), syncSelection: syncSelectionSchema.optional() }),
        outputSchema: z.object({ id: z.string() }),
        handler: async (ctx, input) => {
            const owner = { ...input, organizationId: ctx.organizationId, userId: ctx.userId };
            if (input.connectorId) {
                const c = await ctx.services.db.knowledge.getConnector({ organizationId: ctx.organizationId, connectorId: input.connectorId });
                if (
                    c.provider !== 'drive' ||
                    c.knowledgeModelId !== input.knowledgeModelId ||
                    (c.driveAuthorizedBy ?? c.createdBy) !== ctx.userId ||
                    (input.syncSelection && (c.driveAuthorizedBy !== ctx.userId || input.revision !== c.configRevision))
                )
                    throw new Error('Drive selection unavailable. Reopen the connection.');
            }
            const token = await drivePickerAccess(ctx.services.db, owner, () => driveBrowserId({ secure: ctx.services.req?.nextUrl.protocol === 'https:' }));
            const chosen = await getDriveFolder(token, input.folderId);
            const syncSelection = input.syncSelection && (await resolveDriveSelection(token, chosen.id, input.syncSelection, true));
            const result = await ctx.services.db.knowledge.connectDriveFolder({ ...owner, folderId: chosen.id, name: chosen.name, syncSelection });
            getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
            return result;
        },
    }),
];
