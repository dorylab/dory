import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { ActionError } from '@dory/actions';
import type { DBService } from '@dory/database';
import { createLocalDatabaseFile, writeResultDatabase } from '@dory/drivers/database';
import { newEntityId } from '@dory/shared/id';
import type { ConnectionCreateInput } from '@dory/shared/types/connections';
import { createCredentiallessDefaultIdentity } from './credentialless-identity';

type ManagedSqliteInput = {
    userId: string;
    organizationId: string;
    policyRevision: string;
    channel?: 'work' | 'standalone';
    name: string;
    table: string | null;
    count: number;
    signal: AbortSignal;
};

async function prepareDatabase(file: string, { table, count, signal }: ManagedSqliteInput) {
    if (!table) return createLocalDatabaseFile('sqlite', file);
    const rows = Array.from({ length: count }, (_, i) => ({ id: i + 1, name: 'Sample ' + (i + 1), email: 'sample' + (i + 1) + '@example.com' }));
    // The driver creates the table and inserts in one transaction, then reopens
    // the file read-only and verifies SELECT COUNT(*) before publication.
    await writeResultDatabase(
        file,
        {
            format: 'sqlite',
            table,
            fields: [
                { name: 'id', type: 'int64' },
                { name: 'name', type: 'string' },
                { name: 'email', type: 'string' },
            ],
            result: { name: table, columns: ['id', 'name', 'email'], rows },
        },
        signal,
    );
}

function fallbackNames(name: string, id: string) {
    // Bound contention and keep the 128-character limit without splitting a surrogate pair.
    const suffixes = ['2', '3', '4', '5', '6', '7', '8', '9', '10', id.slice(-8)];
    return suffixes.map(number => {
        const suffix = ` (${number})`;
        const base = name
            .slice(0, 128 - suffix.length)
            .replace(/[\uD800-\uDBFF]$/, '')
            .trimEnd();
        return base + suffix;
    });
}

export async function createManagedSqlite(db: DBService, input: ManagedSqliteInput) {
    const { organizationId, userId, name, table, count, signal } = input;
    const profile = process.env.DORY_DESKTOP_USER_DATA_PATH?.trim();
    const root = path.resolve(
        /* turbopackIgnore: true */ process.env.DORY_LOCAL_FILES_STORAGE_DIR?.trim() || (profile ? path.join(profile, 'data', 'local-files') : 'localdata/local-files'),
    );
    const id = newEntityId();
    let directory: string | undefined;
    let registering = false;
    try {
        signal.throwIfAborted();
        await mkdir(root, { recursive: true, mode: 0o700 });
        // Never compute paths from a model-supplied name, table, or workspace id.
        directory = await mkdtemp(path.join(root, 'sqlite-'));
        const file = path.join(directory, 'main.sqlite');
        await prepareDatabase(file, input);
        await chmod(file, 0o600);
        const policy = await db.chat.writes.policy(organizationId, input.channel);
        if (!policy.writable || policy.revision !== input.policyRevision) {
            throw new ActionError('ACTION_FORBIDDEN', 'Work database permissions changed. Review the request again.');
        }
        const connection: ConnectionCreateInput & { id: string } = {
            id,
            organizationId,
            name,
            type: 'sqlite',
            engine: 'sqlite',
            host: null,
            port: null,
            database: 'main',
            path: file,
            status: 'Connected',
        };
        const identity = createCredentiallessDefaultIdentity(connection);
        signal.throwIfAborted();
        registering = true;
        // As with other host-managed local files, keep this path local to the runtime.
        const result = await db.connections.create(
            userId,
            organizationId,
            {
                connection,
                identities: [{ organizationId, connectionId: id, name: identity.name, username: identity.username, database: 'main', isDefault: true }],
            },
            input.channel === 'work' ? { fallbackNames: fallbackNames(name, id) } : undefined,
        );
        return { connectionId: result.connection.id, name: result.connection.name, database: 'main' as const, table, rowCount: count };
    } catch (cause) {
        // A failed response can follow a successful commit. Keep the file if
        // persistence cannot be ruled out, even when the repository is offline.
        const saved = registering && (await db.connections.getById(organizationId, id).catch(() => true));
        if (directory && !saved) await rm(directory, { recursive: true, force: true });
        if (cause instanceof ActionError) throw cause;
        if (cause instanceof Error && cause.name === 'ConnectionDuplicateNameError') {
            throw new ActionError('ACTION_INPUT_INVALID', 'A connection with this name already exists. Choose another name.', { details: { reason: 'duplicateName' } });
        }
        throw new ActionError(
            'ACTION_EXECUTION_FAILED',
            saved ? 'Check the new SQLite connection before retrying. Its registration could not be verified.' : 'Could not create the managed SQLite database.',
            { cause, details: saved ? undefined : { reason: 'sqliteCreation' } },
        );
    }
}
