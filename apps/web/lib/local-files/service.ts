import fs from 'node:fs/promises';
import path from 'node:path';

import { buildReadSql, fingerprintSourceStat, inspectSource, normalizeDatasetSchemaName, normalizeRelationName, statSource } from '@dory/files';
import type { DBService } from '@dory/database';
import type { DbExecutor } from '@dory/database/types';
import { createLocalDatabaseFile } from '@dory/drivers/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { includesSources } from '@dory/shared/types/source-scope';
import { withLocalFilesTransaction, type LocalFilesTransaction } from '@dory/drivers/database/duckdb/local-files';
import type { BaseConnection } from '@dory/drivers/core';
import type {
    DatasetColumnSnapshot,
    LocalFilesDatasetDetailResponse,
    LocalFileRelationManifest,
    LocalFileRelationMode,
    LocalFilesCreateRequest,
    LocalFilesGroupRequest,
    LocalFilesInspectRequest,
    LocalFilesRefreshRequest,
    LocalFilesUpdateRequest,
} from '@dory/shared/types/local-files';
import { newEntityId } from '@dory/shared/id';
import { getRuntimeForServer } from '@dory/shared/runtime';

import { getOrCreateConnectionPool } from '@/lib/connection/connection-service';
import { checkLocalFileSource, getWorkspacePath } from '@/lib/connection/duckdb-paths';
import { fallbackNames } from '@/lib/connection/fallback-names';
import { desktopGroup, groupRelations } from './group';
import { withStagedSources } from './staging';

export type LocalFilesContext = {
    db: DBService;
    userId: string;
    organizationId: string;
};

type DescribeRow = {
    column_name?: string;
    column_type?: string;
    null?: string;
    nullable?: string;
};

type RefreshRelationInput = {
    id: string;
    datasetId: string;
    schemaName: string;
    relationName: string;
    previousSourceFingerprint?: string | null;
    manifest: LocalFileRelationManifest;
    preparedSnapshots?: DatasetColumnSnapshot[];
    cacheTable?: string;
};

const DATASET_CONNECTION_OPTION_MODE = 'localFilesDataset';

async function requireDatasetAccess(ctx: LocalFilesContext, target: 'create' | 'inspect' | 'rebind' | { connectionId: string; level: 'read' | 'write' }) {
    if (getRuntimeForServer() === 'desktop') return;
    const access = await ctx.db.organizations.resolveAccess(ctx.organizationId, ctx.userId);
    const denied = () => new DatabaseError('Data source access denied.', 403);
    if (!access?.permissions.imports.run || access.sourceScope === undefined) throw denied();
    if (typeof target === 'object') {
        if (!includesSources(access.sourceScope, [target.connectionId], target.level)) throw denied();
        return;
    }
    // Choosing a server path can change which data a connection exposes.
    // Scoped importers can refresh their saved source, but cannot retarget it.
    const { connection, workspace } = access.permissions;
    if (access.sourceScope !== null || !workspace.write) throw denied();
    const allowed = { create: connection.create, rebind: connection.update, inspect: connection.create || connection.update };
    if (!allowed[target]) throw denied();
}

function assertLocalFilesRuntime() {
    const runtime = getRuntimeForServer();
    if (runtime && runtime !== 'desktop' && runtime !== 'web' && runtime !== 'docker') {
        throw new Error('Open Files are only available in desktop or self-hosted web runtime');
    }
}

function quoteIdentifier(value: string) {
    return `"${value.replace(/"/g, '""')}"`;
}

function qualifiedRelation(schemaName: string, relationName: string) {
    return `${quoteIdentifier(schemaName)}.${quoteIdentifier(relationName)}`;
}

function physicalTableName(relationName: string) {
    return `_${normalizeRelationName(relationName)}_cache`;
}

function sourceDescriptorFromPath(backend: string, filePath: string) {
    if (backend !== 'serverPath') {
        throw new Error(`Unsupported file backend: ${backend}`);
    }
    return {
        backend: 'serverPath' as const,
        filePath,
    };
}

function localFilesConnectionOptions(input: { datasetId?: string | null; schemaName?: string | null; fileCount?: number; sourcePath: string; sourceType: string }) {
    return JSON.stringify({
        mode: DATASET_CONNECTION_OPTION_MODE,
        managedBy: 'local-files',
        createIfMissing: getRuntimeForServer() === 'desktop',
        datasetId: input.datasetId ?? null,
        schemaName: input.schemaName ?? null,
        fileCount: input.fileCount,
        sourcePath: input.sourcePath,
        sourceType: input.sourceType,
    });
}

function schemaNameForDataset(name: string, connectionId: string, explicitSchemaName?: string) {
    const base = normalizeDatasetSchemaName(explicitSchemaName || name);
    const suffix = connectionId
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(-8)
        .toLowerCase();
    return normalizeDatasetSchemaName(`${base}_${suffix || 'dataset'}`);
}

function parseOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
    return {};
}

function safeJsonStringify(value: unknown) {
    return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item));
}

export function isLocalFilesDatasetConnection(connection: { type?: string | null; options?: string | null }) {
    if (connection.type !== 'duckdb') return false;
    const options = parseOptions(connection.options);
    return options.managedBy === 'local-files' && options.mode === DATASET_CONNECTION_OPTION_MODE;
}

export async function matchingLocalFiles(ctx: LocalFilesContext, filePath: string) {
    assertLocalFilesRuntime();
    await requireDatasetAccess(ctx, 'create');
    checkLocalFileSource(ctx.organizationId, { backend: 'serverPath', filePath });
    // An old installation can have several independent connections to one
    // path. Preserve them, and never implicitly refresh a cached dataset.
    const matches = await ctx.db.localFiles.matchingSources(ctx.organizationId, filePath.trim());
    return matches.flatMap(({ id, name, options }) => {
        const config = parseOptions(options);
        return config.managedBy === 'local-files' && config.mode === DATASET_CONNECTION_OPTION_MODE && config.datasetId && !config.fileCount ? [{ id, name }] : [];
    });
}

function inferSemantic(columnName: string, columnType: string): string | null {
    const name = columnName.toLowerCase();
    const type = columnType.toLowerCase();
    if (/(^|_)id$/.test(name) || name.endsWith('_id')) return 'identifier';
    if (name.includes('email')) return 'email';
    if (name.includes('phone')) return 'phone';
    if (name.includes('url') || name.includes('uri')) return 'url';
    if (name.includes('date') || name.includes('time') || type.includes('date') || type.includes('time')) return 'temporal';
    if (name.includes('amount') || name.includes('price') || name.includes('cost') || name.includes('revenue')) return 'money';
    if (type.includes('int') || type.includes('double') || type.includes('decimal') || type.includes('float')) return 'numeric';
    return null;
}

async function getWorkspaceConnection(ctx: LocalFilesContext, connectionId: string): Promise<BaseConnection> {
    const poolEntry = await getOrCreateConnectionPool(ctx.organizationId, connectionId);
    if (!poolEntry) {
        throw new Error('Failed to initialize Local Files DuckDB workspace');
    }
    if (getRuntimeForServer() !== 'desktop' && (poolEntry.config.type !== 'duckdb' || poolEntry.config.path !== getWorkspacePath(ctx.organizationId, connectionId))) {
        throw new DatabaseError('Invalid Local Files workspace.', 403);
    }
    return poolEntry.instance;
}

async function loadDuckDbExtensions(connection: BaseConnection) {
    if (getRuntimeForServer() !== 'desktop') return;
    try {
        await connection.command('LOAD excel');
        return;
    } catch {
        // Builds without linked or previously installed Excel need to install it first.
    }
    try {
        await connection.command('INSTALL excel');
        await connection.command('LOAD excel');
    } catch {
        // CSV/JSON/Parquet still work without the Excel extension.
    }
}

function withDatasetTransaction<T>(ctx: LocalFilesContext, connection: BaseConnection, action: (tx: LocalFilesTransaction) => Promise<T>) {
    return withStagedSources(ctx.organizationId, stage =>
        withLocalFilesTransaction(connection, tx =>
            action({
                ...tx,
                cache: async (schema, table, relation, createOnly) => tx.cache(schema, table, { ...relation, duckdbPath: await stage(relation.duckdbPath) }, createOnly),
            }),
        ),
    );
}

async function materializeRelation(connection: LocalFilesTransaction, schemaName: string, relation: LocalFileRelationManifest, cacheTable?: string, createOnly = false) {
    const relationName = normalizeRelationName(relation.relationName);
    if (relation.mode === 'materialized') {
        throw new Error('Materialized Local Files relations are reserved for a future release');
    }

    await connection.command(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schemaName)}`);

    const desktop = getRuntimeForServer() === 'desktop';
    if (relation.mode === 'cached' || !desktop) {
        const tableName = cacheTable ?? physicalTableName(relationName);
        if (desktop) {
            await connection.command(`CREATE OR REPLACE TABLE ${qualifiedRelation(schemaName, tableName)} AS ${buildReadSql({ ...relation, relationName })}`);
        } else {
            await connection.cache(schemaName, tableName, relation, createOnly);
        }
        const create = createOnly ? 'CREATE VIEW' : 'CREATE OR REPLACE VIEW';
        await connection.command(`${create} ${qualifiedRelation(schemaName, relationName)} AS SELECT * FROM ${qualifiedRelation(schemaName, tableName)}`);
        return;
    }

    await connection.command(`CREATE OR REPLACE VIEW ${qualifiedRelation(schemaName, relationName)} AS ${buildReadSql({ ...relation, relationName })}`);
}

async function dropRelation(connection: LocalFilesTransaction, schemaName: string, relation: { relationName: string; mode?: string | null; physicalTableName?: string | null }) {
    const relationName = normalizeRelationName(relation.relationName);
    await connection.command(`DROP VIEW IF EXISTS ${qualifiedRelation(schemaName, relationName)}`);
    if (relation.mode === 'cached' && (relation.physicalTableName || getRuntimeForServer() === 'desktop')) {
        await connection.command(`DROP TABLE IF EXISTS ${qualifiedRelation(schemaName, relation.physicalTableName ?? physicalTableName(relationName))}`);
    }
}

function parseNullable(value: string | undefined): boolean | null {
    if (!value) return null;
    const normalized = value.toLowerCase();
    if (normalized === 'yes' || normalized === 'true') return true;
    if (normalized === 'no' || normalized === 'false') return false;
    return null;
}

async function collectColumnSnapshots(connection: LocalFilesTransaction, schemaName: string, relationName: string): Promise<DatasetColumnSnapshot[]> {
    const qualified = qualifiedRelation(schemaName, relationName);
    const describe = await connection.query<DescribeRow>(`DESCRIBE SELECT * FROM ${qualified}`);
    const summarize = await connection.query<Record<string, unknown>>(`SUMMARIZE SELECT * FROM ${qualified}`);
    const summaryByColumn = new Map<string, Record<string, unknown>>();
    for (const row of summarize.rows ?? []) {
        const name = String(row.column_name ?? row.name ?? '');
        if (name) summaryByColumn.set(name, row);
    }

    const snapshots: DatasetColumnSnapshot[] = [];
    for (const row of describe.rows ?? []) {
        const name = row.column_name;
        if (!name) continue;
        const type = row.column_type ?? 'UNKNOWN';
        const sampleResult = await connection.query<{ value: unknown }>(
            `SELECT DISTINCT ${quoteIdentifier(name)} AS value FROM ${qualified} WHERE ${quoteIdentifier(name)} IS NOT NULL LIMIT 5`,
        );
        snapshots.push({
            name,
            type,
            nullable: parseNullable(row.null ?? row.nullable),
            detectedSemantic: inferSemantic(name, type),
            sampleValues: (sampleResult.rows ?? []).map(sample => sample.value),
            summary: summaryByColumn.get(name) ?? null,
        });
    }

    return snapshots;
}

function columnSignature(columns: DatasetColumnSnapshot[]) {
    return columns.map(column => `${column.name}:${column.type}:${column.nullable}`).join('|');
}

function existingColumnSignature(rows: Array<{ columnName: string; columnType: string; nullable: string | null }>) {
    return rows.map(column => `${column.columnName}:${column.columnType}:${column.nullable == null ? 'null' : column.nullable === 'true'}`).join('|');
}

async function resolveRefreshSource(ctx: LocalFilesContext, manifest: LocalFileRelationManifest) {
    checkLocalFileSource(ctx.organizationId, manifest.source);
    const stat = await statSource(manifest.source);
    return { ...manifest, duckdbPath: stat.path, sourceType: stat.sourceType, sourceFingerprint: fingerprintSourceStat(stat) };
}

async function runRefreshPipeline(ctx: LocalFilesContext, connection: LocalFilesTransaction, relation: RefreshRelationInput, reason: string) {
    const manifest = relation.preparedSnapshots ? relation.manifest : await resolveRefreshSource(ctx, relation.manifest);
    const { sourceFingerprint } = manifest;
    const operation = await ctx.db.localFiles.createRefreshOperation({
        organizationId: ctx.organizationId,
        datasetId: relation.datasetId,
        relationId: relation.id,
        reason,
        sourceFingerprint,
        previousSourceFingerprint: relation.previousSourceFingerprint ?? null,
    });

    try {
        if (!relation.preparedSnapshots) await materializeRelation(connection, relation.schemaName, manifest, relation.cacheTable);

        const nextSnapshots = relation.preparedSnapshots ?? (await collectColumnSnapshots(connection, relation.schemaName, relation.relationName));
        const previousSnapshots = await ctx.db.localFiles.getColumnSnapshotsForRelation(relation.id);
        const schemaDriftStatus = previousSnapshots?.length && existingColumnSignature(previousSnapshots) !== columnSignature(nextSnapshots) ? 'changed' : 'none';

        await ctx.db.localFiles.replaceColumnSnapshots(
            relation.id,
            nextSnapshots.map((snapshot, index) => ({
                organizationId: ctx.organizationId,
                datasetId: relation.datasetId,
                relationId: relation.id,
                columnName: snapshot.name,
                columnType: snapshot.type,
                nullable: snapshot.nullable == null ? null : snapshot.nullable ? 'true' : 'false',
                detectedSemantic: snapshot.detectedSemantic,
                sampleValues: safeJsonStringify(snapshot.sampleValues),
                summary: safeJsonStringify(snapshot.summary ?? {}),
                ordinalPosition: index,
            })),
        );
        await ctx.db.localFiles.updateRelationRefreshState(relation.id, {
            status: 'ready',
            sourceFingerprint,
            lastSourceFingerprint: sourceFingerprint,
            schemaDriftStatus,
        });
        await ctx.db.localFiles.finishRefreshOperation(operation.id, {
            status: 'success',
            schemaDriftStatus,
            sourceFingerprint,
            previousSourceFingerprint: relation.previousSourceFingerprint ?? null,
        });

        return { schemaDriftStatus, sourceFingerprint };
    } catch (error: any) {
        const message = error?.message ?? String(error);
        await ctx.db.localFiles.updateRelationRefreshState(relation.id, {
            status: 'error',
            sourceFingerprint,
            schemaDriftStatus: 'unknown',
            error: message,
        });
        await ctx.db.localFiles.finishRefreshOperation(operation.id, {
            status: 'error',
            schemaDriftStatus: 'unknown',
            sourceFingerprint,
            previousSourceFingerprint: relation.previousSourceFingerprint ?? null,
            error: message,
        });
        throw error;
    }
}

export async function inspectLocalFiles(ctx: LocalFilesContext, request: LocalFilesInspectRequest) {
    assertLocalFilesRuntime();
    await requireDatasetAccess(ctx, 'inspect');
    checkLocalFileSource(ctx.organizationId, request.source);
    const source = await statSource(request.source);
    const relations =
        source.sourceType === 'excel' && getRuntimeForServer() !== 'desktop'
            ? await withStagedSources(ctx.organizationId, async stage => {
                  const sheets = await inspectSource({ backend: 'serverPath', filePath: await stage(source.path) });
                  return sheets.map(sheet => ({ ...sheet, source: request.source, duckdbPath: source.path, sourceFingerprint: fingerprintSourceStat(source) }));
              })
            : await inspectSource(request.source);
    return {
        source,
        relations,
    };
}

export async function createLocalFilesDataset(ctx: LocalFilesContext, input: LocalFilesCreateRequest | LocalFilesGroupRequest) {
    assertLocalFilesRuntime();
    await requireDatasetAccess(ctx, 'create');
    if ('files' in input) {
        if (getRuntimeForServer() !== 'desktop') throw new DatabaseError('Local file batches require Desktop.', 403);
        const { files, name } = desktopGroup.parse(input);
        const groups = [];
        for (const { filePath, tableName } of files) {
            const source = { backend: 'serverPath' as const, filePath };
            checkLocalFileSource(ctx.organizationId, source);
            groups.push({ tableName, source: await statSource(source), relations: await inspectSource(source) });
        }
        if (new Set(groups.map(group => group.source.path)).size !== files.length) throw new DatabaseError('Select distinct files.', 400);
        const relations = groupRelations(groups);
        return createDataset(
            ctx,
            { name, source: relations[0].source, relations },
            groups.map(group => group.source),
        );
    }
    checkLocalFileSource(ctx.organizationId, input.source);
    return createDataset(ctx, input, [await statSource(input.source)]);
}

async function createDataset(ctx: LocalFilesContext, request: LocalFilesCreateRequest, sources: Awaited<ReturnType<typeof statSource>>[]) {
    const source = sources[0];
    const fileCount = sources.length > 1 ? sources.length : undefined;
    const connectionId = newEntityId();
    const workspacePath = getWorkspacePath(ctx.organizationId, connectionId);
    await fs.mkdir(path.dirname(workspacePath), { recursive: true });
    const name = request.name.trim();
    const connection = {
        id: connectionId,
        organizationId: ctx.organizationId,
        type: 'duckdb',
        engine: 'duckdb',
        name,
        description: 'Open Files dataset',
        host: null,
        port: null,
        path: workspacePath,
        options: localFilesConnectionOptions({ fileCount, sourcePath: source.path, sourceType: source.sourceType }),
        status: 'Connected',
        environment: 'local-files',
        tags: 'local-files',
    } as const;
    let visibleConnection = await ctx.db.connections.create(
        ctx.userId,
        ctx.organizationId,
        {
            connection,
            identities: [{ organizationId: ctx.organizationId, connectionId, name: 'DuckDB', username: 'duckdb', isDefault: true }],
        },
        { fallbackNames: fallbackNames(name, connectionId) },
    );

    try {
        if (getRuntimeForServer() !== 'desktop') await createLocalDatabaseFile('duckdb', workspacePath);
        const connection = await getWorkspaceConnection(ctx, visibleConnection.connection.id);
        await loadDuckDbExtensions(connection);

        const schemaName = schemaNameForDataset(visibleConnection.connection.name, visibleConnection.connection.id, request.schemaName);
        const requestedMode: LocalFileRelationMode = request.mode ?? 'virtual';
        const relations = request.relations.map(relation => ({
            ...relation,
            ...(fileCount ? {} : { source: request.source, duckdbPath: source.path, sourceType: source.sourceType }),
            relationName: normalizeRelationName(relation.relationName),
            mode: getRuntimeForServer() === 'desktop' ? (relation.mode ?? requestedMode) : ('cached' as const),
        }));

        const created = await ctx.db.localFiles.createDatasetWithRelations({
            fileAssets: sources.map(source => ({
                organizationId: ctx.organizationId,
                createdByUserId: ctx.userId,
                backend: source.backend,
                sourceType: source.sourceType,
                path: source.path,
                sizeBytes: String(source.sizeBytes),
                mtimeMs: String(Math.round(source.mtimeMs)),
            })),
            dataset: {
                organizationId: ctx.organizationId,
                createdByUserId: ctx.userId,
                connectionId: visibleConnection.connection.id,
                name: visibleConnection.connection.name,
                schemaName,
            },
            relations: relations.map(relation => ({
                sourcePath: relation.duckdbPath,
                organizationId: ctx.organizationId,
                sourceType: relation.sourceType,
                sheetName: relation.sheetName ?? null,
                relationName: relation.relationName,
                mode: relation.mode,
                duckdbSchema: schemaName,
                duckdbRelation: relation.relationName,
                physicalTableName: relation.mode === 'cached' ? physicalTableName(relation.relationName) : null,
                sourceFingerprint: relation.sourceFingerprint,
                lastSourceFingerprint: null,
                schemaDriftStatus: 'unknown',
                refreshStrategy: 'manual',
                readSql: buildReadSql(relation),
            })),
        });

        await withDatasetTransaction(ctx, connection, async tx => {
            for (const createdRelation of created.relations) {
                const manifest = relations.find(relation => relation.relationName === createdRelation.relationName);
                if (!manifest) continue;
                await runRefreshPipeline(
                    ctx,
                    tx,
                    {
                        id: createdRelation.id,
                        datasetId: created.dataset.id,
                        schemaName,
                        relationName: createdRelation.relationName,
                        previousSourceFingerprint: null,
                        manifest,
                    },
                    'create',
                );
            }
        });
        await ctx.db.localFiles.markDatasetRefresh(ctx.organizationId, created.dataset.id, { status: 'success' });
        await ctx.db.localFiles.markRelationsRefreshed(
            created.relations.map(relation => relation.id),
            { status: 'ready' },
        );
        visibleConnection = await ctx.db.connections.patchConnectionFields(ctx.organizationId, visibleConnection.connection.id, {
            options: localFilesConnectionOptions({
                datasetId: created.dataset.id,
                fileCount,
                schemaName: created.dataset.schemaName,
                sourcePath: source.path,
                sourceType: source.sourceType,
            }),
        });

        return {
            connection: visibleConnection,
            dataset: created.dataset,
            fileAsset: created.fileAsset,
            relations: created.relations,
        };
    } catch (error) {
        await ctx.db.connections.delete(ctx.organizationId, visibleConnection.connection.id).catch(cleanupError => {
            console.warn('[local-files] failed to clean up incomplete dataset connection:', cleanupError);
        });
        throw error;
    }
}

function toDatasetDetail(record: {
    dataset: {
        id: string;
        connectionId: string;
        name: string;
        schemaName: string;
        status: string;
        refreshStatus: string;
    };
    relations: Array<{
        fileAssetId: string;
        sourceType: string;
        sheetName: string | null;
        relationName: string;
        mode: string;
        sourceFingerprint: string | null;
    }>;
    fileAssets: Array<{
        id: string;
        backend: string;
        sourceType: string;
        path: string;
        sizeBytes: string | null;
        mtimeMs: string | null;
    }>;
}): LocalFilesDatasetDetailResponse {
    const firstAsset = record.fileAssets[0];
    if (!firstAsset) {
        throw new Error('Local Files source asset not found');
    }
    const assetById = new Map(record.fileAssets.map(asset => [asset.id, asset]));
    const source: LocalFilesDatasetDetailResponse['source'] = {
        backend: firstAsset.backend as LocalFilesDatasetDetailResponse['source']['backend'],
        path: firstAsset.path,
        sizeBytes: Number(firstAsset.sizeBytes ?? 0),
        mtimeMs: Number(firstAsset.mtimeMs ?? 0),
        sourceType: firstAsset.sourceType as LocalFilesDatasetDetailResponse['source']['sourceType'],
    };

    return {
        dataset: {
            id: record.dataset.id,
            connectionId: record.dataset.connectionId,
            name: record.dataset.name,
            schemaName: record.dataset.schemaName,
            status: record.dataset.status,
            refreshStatus: record.dataset.refreshStatus,
        },
        source,
        relations: record.relations.map(relation => {
            const asset = assetById.get(relation.fileAssetId) ?? firstAsset;
            return {
                sourceType: relation.sourceType as LocalFileRelationManifest['sourceType'],
                source: sourceDescriptorFromPath(asset.backend, asset.path),
                duckdbPath: asset.path,
                sheetName: relation.sheetName ?? undefined,
                relationName: relation.relationName,
                mode: relation.mode as LocalFileRelationMode,
                sourceFingerprint: relation.sourceFingerprint ?? '',
            };
        }),
    };
}

export async function getLocalFilesDataset(ctx: LocalFilesContext, request: { datasetId?: string | null; connectionId?: string | null }) {
    assertLocalFilesRuntime();
    const record =
        (request.connectionId ? await ctx.db.localFiles.getDatasetByConnectionId(ctx.organizationId, request.connectionId) : null) ??
        (request.datasetId ? await ctx.db.localFiles.getDataset(ctx.organizationId, request.datasetId) : null);
    if (!record) {
        throw new Error('Local Files dataset not found');
    }
    await requireDatasetAccess(ctx, { connectionId: record.dataset.connectionId, level: 'read' });
    return toDatasetDetail(record);
}

export async function updateLocalFilesDataset(ctx: LocalFilesContext, datasetId: string, request: LocalFilesUpdateRequest) {
    assertLocalFilesRuntime();
    const existing = await ctx.db.localFiles.getDataset(ctx.organizationId, datasetId);
    if (!existing) {
        throw new Error('Local Files dataset not found');
    }

    await requireDatasetAccess(ctx, 'rebind');
    if (existing.fileAssets.length > 1) throw new DatabaseError('Cannot replace multiple files with a single file.', 409);
    checkLocalFileSource(ctx.organizationId, request.source);
    const source = await statSource(request.source);
    const connection = await getWorkspaceConnection(ctx, existing.dataset.connectionId);
    await loadDuckDbExtensions(connection);

    const requestedMode: LocalFileRelationMode = request.mode ?? 'virtual';
    const sourceFingerprint = fingerprintSourceStat(source);
    const relations = request.relations.map(relation => ({
        ...relation,
        source: request.source,
        duckdbPath: source.path,
        sourceFingerprint,
        sourceType: source.sourceType,
        relationName: normalizeRelationName(relation.relationName),
        mode: getRuntimeForServer() === 'desktop' ? (relation.mode ?? requestedMode) : ('cached' as const),
    }));

    if (!relations.length || new Set(relations.map(r => r.relationName)).size !== relations.length) throw new Error('Expected unique Local Files relations.');
    const desktop = getRuntimeForServer() === 'desktop';
    return withDatasetTransaction(ctx, connection, async tx => {
        const schema = existing.dataset.schemaName;
        for (const relation of existing.relations) await dropRelation(tx, schema, relation);
        // Finish all fallible file reads before replacing application metadata.
        const snapshots = new Map<string, DatasetColumnSnapshot[]>();
        const cacheNames = new Map<string, string>();
        for (const relation of relations) {
            // Never derive a Web cache name from a view name. That table may belong to the user.
            const table = desktop ? physicalTableName(relation.relationName) : `_dory_${newEntityId()}_cache`;
            cacheNames.set(relation.relationName, table);
            await materializeRelation(tx, schema, relation, table, !desktop);
            snapshots.set(relation.relationName, await collectColumnSnapshots(tx, schema, relation.relationName));
        }
        const save = async (files: DBService['localFiles'], executor?: DbExecutor) => {
            const updated = await files.replaceDatasetSourceAndRelations(ctx.organizationId, datasetId, {
                fileAsset: {
                    organizationId: ctx.organizationId,
                    createdByUserId: ctx.userId,
                    backend: source.backend,
                    sourceType: source.sourceType,
                    path: source.path,
                    sizeBytes: String(source.sizeBytes),
                    mtimeMs: String(Math.round(source.mtimeMs)),
                },
                dataset: {
                    name: request.name.trim(),
                },
                relations: relations.map(relation => ({
                    organizationId: ctx.organizationId,
                    sourceType: relation.sourceType,
                    sheetName: relation.sheetName ?? null,
                    relationName: relation.relationName,
                    mode: relation.mode,
                    duckdbSchema: existing.dataset.schemaName,
                    duckdbRelation: relation.relationName,
                    physicalTableName: relation.mode === 'cached' ? cacheNames.get(relation.relationName) : null,
                    sourceFingerprint: relation.sourceFingerprint,
                    lastSourceFingerprint: null,
                    schemaDriftStatus: 'unknown',
                    refreshStrategy: 'manual',
                    readSql: buildReadSql(relation),
                })),
            });

            for (const updatedRelation of updated.relations) {
                const manifest = relations.find(relation => relation.relationName === updatedRelation.relationName);
                if (!manifest) continue;
                await runRefreshPipeline(
                    { ...ctx, db: { ...ctx.db, localFiles: files } },
                    tx,
                    {
                        id: updatedRelation.id,
                        datasetId: updated.dataset.id,
                        schemaName: updated.dataset.schemaName,
                        relationName: updatedRelation.relationName,
                        previousSourceFingerprint: null,
                        manifest,
                        preparedSnapshots: snapshots.get(updatedRelation.relationName),
                    },
                    'manual',
                );
            }
            if (desktop) await tx.commit();
            await files.markDatasetRefresh(ctx.organizationId, updated.dataset.id, { status: 'success' });
            await files.markRelationsRefreshed(
                updated.relations.map(relation => relation.id),
                { status: 'ready' },
            );
            const connectionItem = await ctx.db.connections.patchConnectionFields(
                ctx.organizationId,
                updated.dataset.connectionId,
                {
                    name: updated.dataset.name,
                    options: localFilesConnectionOptions({
                        datasetId: updated.dataset.id,
                        schemaName: updated.dataset.schemaName,
                        sourcePath: source.path,
                        sourceType: source.sourceType,
                    }),
                },
                executor,
            );
            // All Web metadata writes (including the unique connection name) must
            // succeed before committing the new views. A DuckDB failure aborts them.
            if (!desktop) await tx.commit();
            return {
                connection: connectionItem,
                dataset: updated.dataset,
                fileAsset: updated.fileAsset,
                relations: updated.relations,
            };
        };
        return desktop ? save(ctx.db.localFiles) : ctx.db.localFiles.withRebindTransaction(save);
    });
}

export async function refreshLocalFilesDataset(ctx: LocalFilesContext, request: LocalFilesRefreshRequest) {
    assertLocalFilesRuntime();
    const record = await ctx.db.localFiles.getDataset(ctx.organizationId, request.datasetId);
    if (!record) {
        throw new Error('Local Files dataset not found');
    }

    await requireDatasetAccess(ctx, { connectionId: record.dataset.connectionId, level: 'write' });
    const connection = await getWorkspaceConnection(ctx, record.dataset.connectionId);
    await loadDuckDbExtensions(connection);

    const upgrades: { id: string; physicalTableName: string }[] = [];
    const inputs: RefreshRelationInput[] = record.relations.map(relation => {
        const asset = record.fileAssets.find(item => item.id === relation.fileAssetId);
        if (!asset?.path) throw new Error('Local Files source asset not found');
        let cacheTable = relation.physicalTableName ?? undefined;
        if (getRuntimeForServer() !== 'desktop' && relation.mode === 'virtual') {
            // Use a stable, relation-specific name so retries never overwrite
            // a user table named after the old view.
            cacheTable = `_dory_${relation.id}_cache`;
            upgrades.push({ id: relation.id, physicalTableName: cacheTable });
        }
        return {
            id: relation.id,
            datasetId: record.dataset.id,
            schemaName: record.dataset.schemaName,
            relationName: relation.relationName,
            previousSourceFingerprint: relation.lastSourceFingerprint,
            cacheTable,
            manifest: {
                sourceType: relation.sourceType as LocalFileRelationManifest['sourceType'],
                source: sourceDescriptorFromPath(asset.backend, asset.path),
                duckdbPath: asset.path,
                sheetName: relation.sheetName ?? undefined,
                relationName: relation.relationName,
                mode: relation.mode as LocalFileRelationMode,
                sourceFingerprint: relation.sourceFingerprint ?? '',
            },
        };
    });
    await withDatasetTransaction(ctx, connection, async tx => {
        // A failed later sheet must not publish the earlier sheets' new
        // column snapshots or fingerprints during a legacy conversion.
        if (upgrades.length) {
            for (const input of inputs) {
                input.manifest = await resolveRefreshSource(ctx, input.manifest);
                await materializeRelation(tx, input.schemaName, input.manifest, input.cacheTable);
                input.preparedSnapshots = await collectColumnSnapshots(tx, input.schemaName, input.relationName);
            }
        }
        for (const input of inputs) await runRefreshPipeline(ctx, tx, input, 'manual');
    });
    // Publish the new mode only after the workspace transaction commits.
    await ctx.db.localFiles.markVirtualRelationsCached(ctx.organizationId, record.dataset.id, upgrades);
    await ctx.db.localFiles.markDatasetRefresh(ctx.organizationId, record.dataset.id, { status: 'success' });
    await ctx.db.localFiles.markRelationsRefreshed(
        record.relations.map(relation => relation.id),
        { status: 'ready' },
    );
    return upgrades.length ? ((await ctx.db.localFiles.getDataset(ctx.organizationId, record.dataset.id)) ?? record) : record;
}
