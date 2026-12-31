import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { ActionError } from '@dory/actions';
import type { DBService } from '@dory/database';
import { copyDuckDbFile } from '@dory/drivers/database';
import { parseConnectionOptions } from '@dory/drivers/config';
import { newEntityId } from '@dory/shared/id';
import { buildStoredConnectionConfig } from './config';
import { createCredentiallessDefaultIdentity } from './credentialless-identity';
import { duckDbCopyPath } from './duckdb-paths';
import { fallbackNames } from './fallback-names';

export async function duplicateDuckDb(db: DBService, organizationId: string, userId: string, sourceId: string, signal?: AbortSignal) {
    const source = (await db.connections.getById(organizationId, sourceId))?.connection;
    const options = parseConnectionOptions(source?.options);
    if (source?.type !== 'duckdb' || !source.path || options?.mode === 'motherduck' || options?.managedBy === 'local-files' || options?.uploadRevision) {
        throw new ActionError('ACTION_INPUT_INVALID', 'Select a local DuckDB connection.', { status: 400 });
    }

    const id = newEntityId();
    const file = duckDbCopyPath(organizationId, id);
    const directory = path.dirname(file);
    const name =
        source.name
            .slice(0, 123)
            .replace(/[\uD800-\uDBFF]$/, '')
            .trimEnd() + ' copy';
    let created = false;
    let registering = false;
    try {
        signal?.throwIfAborted();
        const config = buildStoredConnectionConfig(source, createCredentiallessDefaultIdentity(source), null, null, undefined, organizationId);
        await mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });
        await mkdir(directory, { mode: 0o700 });
        created = true;
        const database = await copyDuckDbFile(config, file);
        const current = (await db.connections.getById(organizationId, sourceId))?.connection;
        if (!current || current.path !== source.path || current.configVersion !== source.configVersion || current.options !== source.options) {
            throw new ActionError('ACTION_INPUT_INVALID', 'The source changed. Refresh and try again.', { status: 409 });
        }
        const connection = {
            id,
            organizationId,
            name,
            type: 'duckdb' as const,
            engine: 'duckdb',
            host: null,
            port: null,
            path: file,
            database,
            description: source.description ?? undefined,
            environment: source.environment,
            tags: source.tags,
            options: JSON.stringify({ mode: 'local', instanceOptions: { access_mode: 'READ_WRITE' } }),
        };
        const identity = createCredentiallessDefaultIdentity(connection);
        signal?.throwIfAborted();
        registering = true;
        // The file belongs to this runtime, just like a managed SQLite database.
        return await db.connections.create(
            userId,
            organizationId,
            {
                connection,
                identities: [{ organizationId, connectionId: id, name: identity.name, username: identity.username, database, isDefault: true }],
            },
            { fallbackNames: fallbackNames(name, id) },
        );
    } catch (cause) {
        const saved = registering && (await db.connections.getById(organizationId, id).catch(() => true));
        if (created && !saved) await rm(directory, { recursive: true, force: true });
        if (cause instanceof ActionError) throw cause;
        throw new ActionError('ACTION_EXECUTION_FAILED', 'Could not verify the DuckDB copy.', { cause, status: saved ? 500 : 409 });
    }
}
