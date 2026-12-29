import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { destroyDriverPool } from '@dory/drivers/core';
import { writeUploadSnapshot, readLocalFileSchema } from '@dory/drivers/database/duckdb/local-files';
import { inspectSource, normalizeRelationName } from '@dory/files';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import { getRuntimeForServer } from '@dory/shared/runtime';
import type { ConnectionCreateInput } from '@dory/shared/types/connections';
import type { FileUploadPreview, UploadedSourceState, UploadedTable, OpenedFile } from '@dory/shared/types/local-files';
import { uploadSnapshotPath, removeUploadVersion } from '@/lib/connection/duckdb-paths';
import { fallbackNames } from '@/lib/connection/fallback-names';
import { getImportConfig } from '@/lib/server/imports/config';
import type { LocalFilesContext } from './service';
import { groupRelations, uploadGroup } from './group';
import { stageUpload, consumeUpload } from './upload-staging';

function webOnly() {
    if (!['web', 'docker'].includes(getRuntimeForServer() ?? 'web')) throw new DatabaseError('Uploads are only available on Web.', 403);
}
const conflict = () => new DatabaseError('The data source changed. Select the file again.', 409);

export async function uploadState(ctx: LocalFilesContext, id: string): Promise<UploadedSourceState> {
    webOnly();
    const {
        canManage,
        canReplace,
        source: { locked, generation },
    } = await ctx.db.localFiles.uploadTarget(ctx.organizationId, ctx.userId, id);
    return { canManage, canReplace, locked, generation };
}

export async function lockUpload(ctx: LocalFilesContext, id: string, generation: number, locked: boolean) {
    webOnly();
    await ctx.db.localFiles.setUploadLock(ctx.organizationId, ctx.userId, id, generation, locked);
    return uploadState(ctx, id);
}

async function inspect(file: string, previous: UploadedTable[], header = true) {
    const relations = await inspectSource({ backend: 'serverPath', filePath: file }, { mode: 'cached' });
    if (!relations.length || relations.length > 256) throw new DatabaseError('Select a file with 1 to 256 tables.', 400);
    const saved = new Map(previous.map(table => [table.sheetName, table]));
    const names = new Set(previous.map(table => table.relationName));
    const missing = previous.filter(table => !relations.some(row => row.sheetName === table.sheetName));
    if (missing.length) throw new DatabaseError('Missing sheets: ' + missing.map(t => t.sheetName ?? t.relationName).join(', '), 409);
    return relations.map(relation => {
        const original = saved.get(relation.sheetName);
        let name = original?.relationName ?? relation.relationName;
        if (!original) {
            for (let i = 2; names.has(name); i++) name = relation.relationName + '_' + i;
            names.add(name);
        }
        const excelHeader = relation.sourceType === 'excel' ? (previous[0]?.excelHeader ?? header) : undefined;
        return { ...relation, relationName: name, required: Boolean(original), excelHeader };
    });
}

export async function previewUpload(ctx: LocalFilesContext, input: { fileName: string; connectionId?: string; body: Readable; signal: AbortSignal }): Promise<FileUploadPreview> {
    webOnly();
    const { organizationId, userId, db } = ctx;
    const target = input.connectionId ? await db.localFiles.uploadTarget(organizationId, userId, input.connectionId) : null;
    if (target && !target.canReplace) throw new DatabaseError('This source is read-only.', 403);
    const { memberId } = target ?? (await db.localFiles.uploadActor(organizationId, userId));
    const { fileName, connectionId } = input;
    return stageUpload({ organizationId, userId, memberId, fileName, connectionId, generation: target?.source.generation }, input.body, input.signal, async (file, uploadId) => {
        const previous = target?.source.tables ?? [];
        const relations = await inspect(file, previous);
        // Only read the previously published sheets. Optional sheets may be
        // private or malformed and should not be imported during preflight.
        const required: UploadedTable[] = [];
        for (const relation of relations) {
            if (!relation.required) continue;
            const columns = await readLocalFileSchema(relation, input.signal);
            required.push({ relationName: relation.relationName, sheetName: relation.sheetName, columns });
        }
        const addedColumns = checkCompatibility(previous, required);
        return {
            uploadId,
            fileName,
            excelHeader: relations[0].excelHeader,
            addedColumns,
            tables: relations.map(({ sheetName, relationName, required }) => ({ sheetName, relationName, required })),
        };
    });
}

export function cancelUpload(ctx: LocalFilesContext, id: string) {
    webOnly();
    return consumeUpload(ctx, id, async () => true);
}

const singleUpload = z
    .object({
        uploadId: z.string().uuid(),
        excelHeader: z.boolean().optional(),
        name: z.string().trim().min(1).max(128),
        selection: z
            .array(z.object({ index: z.number().int().nonnegative(), name: z.string().trim().min(1).max(128) }).strict())
            .min(1)
            .max(256),
    })
    .strict();

export const commitInput = z.union([singleUpload, uploadGroup]);

function checkCompatibility(previous: UploadedTable[], tables: UploadedTable[]) {
    const changes: string[] = [];
    const added: string[] = [];
    for (const old of previous) {
        const next = tables.find(t => t.sheetName === old.sheetName && t.relationName === old.relationName);
        if (!next) {
            changes.push(old.relationName);
            continue;
        }
        // Previews only describe columns. Only the completed import can prove a
        // table is empty. Treat revisions without a row flag as nonempty.
        if (next.hasRows === false && old.hasRows !== false) {
            throw new DatabaseError(`Cannot replace ${old.relationName} with an empty table. The previous version is unchanged.`, 409);
        }
        const columns = new Map(next.columns.map(c => [c.name, c.type]));
        for (const { name, type } of old.columns) {
            const actual = columns.get(name);
            columns.delete(name);
            if (actual !== type) changes.push(old.relationName + '.' + name + ' (' + type + ' → ' + (actual ?? 'missing') + ')');
        }
        for (const name of columns.keys()) added.push(old.relationName + '.' + name);
    }
    if (changes.length) throw new DatabaseError('Incompatible changes: ' + changes.slice(0, 20).join(', '), 409);
    return added;
}

export async function commitUpload(ctx: LocalFilesContext, request: z.infer<typeof commitInput>, signal?: AbortSignal): Promise<OpenedFile> {
    webOnly();
    const { organizationId, userId, db } = ctx;
    const input = commitInput.parse(request);
    if ('files' in input) {
        const { memberId } = await db.localFiles.uploadActor(organizationId, userId);
        const groups: { tableName: string; relations: Awaited<ReturnType<typeof inspect>>; fileName: string }[] = [];
        // Nest the single-use claims so every staged file remains valid until the snapshot closes.
        async function claim(files: z.infer<typeof uploadGroup>['files'], name: string): Promise<OpenedFile> {
            signal?.throwIfAborted();
            const next = files[groups.length];
            if (!next) {
                const selected = groupRelations(groups);
                const fileNames = groups.flatMap(group => group.relations.map(() => group.fileName));
                return publish(ctx, name, selected, { memberId, fileNames, fileCount: groups.length }, signal);
            }
            return consumeUpload(ctx, next.uploadId, async (info, file) => {
                if (info.connectionId || info.memberId !== memberId) throw new DatabaseError('File upload access denied.', 403);
                groups.push({ tableName: next.tableName, relations: await inspect(file, []), fileName: info.fileName });
                return claim(files, name);
            });
        }
        return claim(input.files, input.name);
    }
    const { uploadId, selection, name, excelHeader } = input;
    return consumeUpload(ctx, uploadId, async (info, file) => {
        const existing = info.connectionId ? await db.localFiles.uploadTarget(organizationId, userId, info.connectionId) : null;
        const actor = existing ?? (await db.localFiles.uploadActor(organizationId, userId));
        if (actor.memberId !== info.memberId || (existing && !existing.canReplace)) throw new DatabaseError('File upload access denied.', 403);
        if (existing && existing.source.generation !== info.generation) throw conflict();
        const previous = existing?.source.tables ?? [];
        const available = await inspect(file, previous, excelHeader);
        const selected = selection.map(({ index, name }) => {
            const relation = available[index];
            if (!relation || (relation.required && name !== relation.relationName)) throw conflict();
            return { ...relation, relationName: normalizeRelationName(name) };
        });
        if (new Set(selection.map(item => item.index)).size !== selected.length || new Set(selected.map(r => r.relationName)).size !== selected.length)
            throw new DatabaseError('Select unique tables and SQL names.', 400);
        return publish(ctx, name, selected, { memberId: info.memberId, connectionId: info.connectionId, fileName: info.fileName, existing }, signal);
    });
}

async function publish(
    ctx: LocalFilesContext,
    name: string,
    selected: Awaited<ReturnType<typeof inspect>>,
    info: {
        memberId: string;
        connectionId?: string;
        fileName?: string;
        fileNames?: string[];
        fileCount?: number;
        existing?: Awaited<ReturnType<LocalFilesContext['db']['localFiles']['uploadTarget']>> | null;
    },
    signal?: AbortSignal,
): Promise<OpenedFile> {
    const { db, organizationId, userId } = ctx;
    const { existing } = info;
    const previous = existing?.source.tables ?? [];
    const connectionId = info.connectionId ?? newEntityId();
    const revision = newEntityId();
    const snapshot = uploadSnapshotPath(organizationId, connectionId, revision);
    const directory = path.dirname(snapshot);
    const options = JSON.stringify({
        mode: 'localFilesDataset',
        managedBy: 'local-files',
        datasetId: connectionId,
        schemaName: 'main',
        sourceType: selected[0].sourceType,
        uploadRevision: revision,
        uploadName: info.fileName,
        fileCount: info.fileCount,
        access_mode: 'READ_ONLY',
        createIfMissing: false,
    });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    let publishing = false;
    try {
        const tables = await writeUploadSnapshot(snapshot, selected, signal);
        if ((await stat(snapshot)).size > getImportConfig().maxMaterializedBytes) throw new DatabaseError('Imported data exceeds the size limit.', 413);
        const { fileNames } = info;
        if (fileNames)
            tables.forEach((table, index) => {
                table.sourceFile = fileNames[index];
            });
        checkCompatibility(previous, tables);
        signal?.throwIfAborted();
        publishing = true;
        if (existing) {
            const old = await db.localFiles.publishUpload(organizationId, userId, connectionId, {
                memberId: info.memberId,
                generation: existing.source.generation,
                revision,
                tables,
                path: snapshot,
                options,
            });
            await destroyDriverPool(connectionId).catch(() => undefined);
            await removeUploadVersion(organizationId, connectionId, old);
        } else {
            const connection: ConnectionCreateInput & { id: string } = {
                id: connectionId,
                organizationId,
                name,
                type: 'duckdb',
                engine: 'duckdb',
                host: null,
                port: null,
                path: snapshot,
                options,
                environment: 'local-files',
                tags: 'local-files',
                status: 'Connected',
            };
            await db.connections.create(
                userId,
                organizationId,
                { connection, identities: [{ organizationId, connectionId, name: 'DuckDB', username: 'duckdb', isDefault: true }] },
                { fallbackNames: fallbackNames(name, connectionId), upload: { memberId: info.memberId, revision, tables } },
            );
        }
        return { connectionId, tableName: tables[0].relationName, label: tables[0].relationName };
    } catch (error) {
        // Don't remove a snapshot after an ambiguous transaction result.
        const unused =
            !publishing ||
            (await db.connections.getById(organizationId, connectionId).then(
                row => row?.connection.path !== snapshot,
                () => false,
            ));
        if (unused) await removeUploadVersion(organizationId, connectionId, revision);
        throw error;
    }
}
