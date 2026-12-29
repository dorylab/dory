import {
    buildStoredConnectionConfig as buildStoredDriverConnectionConfig,
    buildTestConnectionConfig as buildTestDriverConnectionConfig,
    parseConnectionOptions,
    type StoredDriverConnection,
    type StoredDriverIdentity,
    type StoredDriverSsh,
    type TestDriverConnectionPayload,
} from '@dory/drivers/config';
import type { DriverConfig } from '@dory/drivers/types';
import { getRuntimeForServer } from '@dory/shared/runtime';

import { HACKER_NEWS_CONNECTION_PATH, isDemoDuckDbConnectionPath } from '@/lib/demo/connection-path';
import { isDemoDuckDbResourcePath, resolveStoredDatabasePath } from '@/lib/demo/paths';
import { checkDuckDbPath } from './duckdb-paths';

type ErrorFactory = (code: string) => Error;

function applyDuckDbPolicy(config: DriverConfig, originalPath?: string | null, organizationId?: string, storedId?: string) {
    if (config.type !== 'duckdb') return config;
    if (getRuntimeForServer() === 'desktop') return { ...config, duckDbPolicy: 'desktop' as const };

    const demo = originalPath?.trim() === HACKER_NEWS_CONNECTION_PATH || isDemoDuckDbConnectionPath(originalPath);
    if (!demo && config.path) {
        if (!organizationId) throw new Error('DuckDB requires an organization.');
        const revision = config.options?.uploadRevision;
        if (typeof revision === 'string' && storedId) {
            config.options = { ...config.options, access_mode: 'READ_ONLY', instanceOptions: { access_mode: 'READ_ONLY' } };
        }
        checkDuckDbPath(organizationId, config.path, storedId, typeof revision === 'string' ? revision : undefined);
    }
    // Creating a file requires a separate authorized operation, including for
    // managed workspaces. Neither a test nor a reconnect may create one.
    config.options = { ...config.options, createIfMissing: false };
    if (demo) config.options.instanceOptions = { access_mode: 'READ_ONLY' };
    return { ...config, duckDbPolicy: 'restricted' as const };
}

function withDemoDuckDbReadOnlyOptions<Connection extends StoredDriverConnection>(connection: Connection): Connection {
    const type = (connection.type ?? connection.engine)?.toLowerCase();
    if (type !== 'duckdb' || !isDemoDuckDbResourcePath(connection.path)) {
        return connection;
    }

    const options = parseConnectionOptions(connection.options) ?? {};
    const instanceOptions =
        options.instanceOptions && typeof options.instanceOptions === 'object' && !Array.isArray(options.instanceOptions)
            ? { ...(options.instanceOptions as Record<string, unknown>) }
            : {};

    return {
        ...connection,
        options: {
            ...options,
            instanceOptions: {
                ...instanceOptions,
                access_mode: connection.path?.trim() !== HACKER_NEWS_CONNECTION_PATH && typeof instanceOptions.access_mode === 'string' ? instanceOptions.access_mode : 'READ_ONLY',
            },
        },
    };
}

export function buildStoredConnectionConfig(
    connection: StoredDriverConnection,
    identity: StoredDriverIdentity & { password?: string | null },
    ssh?: (StoredDriverSsh & { password?: string | null; privateKey?: string | null; passphrase?: string | null }) | null,
    tls?: Parameters<typeof buildStoredDriverConnectionConfig>[3],
    createError?: ErrorFactory,
    organizationId?: string,
) {
    const config = buildStoredDriverConnectionConfig(withDemoDuckDbReadOnlyOptions(connection), identity, ssh, tls, createError, resolveStoredDatabasePath);
    return applyDuckDbPolicy(config, connection.path, organizationId, connection.id);
}

export function buildTestConnectionConfig(
    payload: TestDriverConnectionPayload & {
        ssh?:
            | (NonNullable<TestDriverConnectionPayload['ssh']> & {
                  password?: string | null;
                  privateKey?: string | null;
                  passphrase?: string | null;
              })
            | null;
    },
    createError?: ErrorFactory,
    organizationId?: string,
) {
    const config = buildTestDriverConnectionConfig(
        {
            ...payload,
            connection: withDemoDuckDbReadOnlyOptions(payload.connection),
        },
        createError,
        resolveStoredDatabasePath,
    );
    if (config.type === 'duckdb') config.options = { ...config.options, createIfMissing: false };
    return applyDuckDbPolicy(config, payload.connection.path, organizationId);
}
