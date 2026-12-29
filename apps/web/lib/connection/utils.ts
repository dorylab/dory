import { currentSourceScope } from '@/lib/server/authz/source-access';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { getDBService } from '@dory/database';

import '@/lib/drivers/register-database-drivers';

import { parseConnectionOptions, pickConnectionIdentity } from '@dory/drivers/config';
import { destroyDriverPool, ensureDriverPool, getDriverPool } from '@dory/drivers/core';
import { BaseConfig } from '@dory/drivers/types';
import type { ConnectionListItem, ConnectionSsh, ConnectionTls } from '@dory/shared/types/connections';

import { buildStoredConnectionConfig } from '@/lib/connection/config';
import { withCredentiallessDefaultIdentity } from '@/lib/connection/credentialless-identity';
import { createSqlAuditConnectionSnapshot, isSqlAuditConnectionSnapshotCurrent, patchDriverPoolForSqlAudit, type SqlAuditConnectionSnapshot } from '@/lib/server/sql-audit';

type SshWithSecrets = ConnectionSsh & { password?: string | null; privateKey?: string | null; passphrase?: string | null };
type TlsWithSecrets = ConnectionTls & {
    caCertificateContent?: string | null;
    clientCertificateContent?: string | null;
    clientPrivateKeyContent?: string | null;
    clientPrivateKeyPassphrase?: string | null;
};

export const CONNECTION_ERROR_CODES = {
    notFound: 'connection_not_found',
    missingHost: 'missing_host',
    missingAccountId: 'missing_account_id',
    missingDatabase: 'missing_database',
    missingPath: 'missing_path',
    missingUsername: 'missing_username',
    missingIdentity: 'missing_identity',
    missingPassword: 'missing_password',
    missingIdentityInfo: 'missing_identity_info',
    missingSshPassword: 'missing_ssh_password',
    missingSshPrivateKey: 'missing_ssh_private_key',
} as const;

export type ConnectionErrorCode = (typeof CONNECTION_ERROR_CODES)[keyof typeof CONNECTION_ERROR_CODES];

export function createConnectionError(code: ConnectionErrorCode) {
    const error = new Error(code) as Error & { code: ConnectionErrorCode };
    error.code = code;
    return error;
}

export function getConnectionErrorCode(error: unknown): ConnectionErrorCode | null {
    if (error && typeof error === 'object' && 'code' in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === 'string') {
            return code as ConnectionErrorCode;
        }
    }

    if (error instanceof Error) {
        const message = error.message;
        if ((Object.values(CONNECTION_ERROR_CODES) as string[]).includes(message)) {
            return message as ConnectionErrorCode;
        }
    }

    return null;
}

export function parseNumber(val: unknown): number | undefined {
    if (typeof val === 'number') return Number.isFinite(val) ? val : undefined;
    if (typeof val === 'string' && val.trim() !== '') {
        const num = Number(val);
        return Number.isFinite(num) ? num : undefined;
    }
    return undefined;
}

export function normalizeOptions(raw: unknown): string | Record<string, unknown> | null {
    if (typeof raw === 'string' || raw === null || typeof raw === 'undefined') return raw as any;
    if (typeof raw === 'object') {
        try {
            return JSON.stringify(raw as Record<string, unknown>);
        } catch {
            return '{}';
        }
    }
    return null;
}

function isLocalFilesDatasetOptions(options: unknown) {
    return Boolean(
        options &&
        typeof options === 'object' &&
        !Array.isArray(options) &&
        (options as Record<string, unknown>).managedBy === 'local-files' &&
        (options as Record<string, unknown>).mode === 'localFilesDataset',
    );
}

async function withLocalFilesSchema(organizationId: string, record: ConnectionListItem): Promise<ConnectionListItem> {
    const options = parseConnectionOptions(record.connection.options) ?? {};
    if (!isLocalFilesDatasetOptions(options) || typeof options.schemaName === 'string') {
        return record;
    }

    const db = await getDBService();
    const dataset = await db.localFiles.getDatasetByConnectionId(organizationId, record.connection.id);
    if (!dataset?.dataset?.schemaName) {
        return record;
    }

    return {
        ...record,
        connection: {
            ...record.connection,
            options: JSON.stringify({
                ...options,
                datasetId: typeof options.datasetId === 'string' ? options.datasetId : dataset.dataset.id,
                schemaName: dataset.dataset.schemaName,
            }),
        },
    };
}

async function ensurePoolWithLatest(config: BaseConfig, auditSnapshot: SqlAuditConnectionSnapshot) {
    const existing = await getDriverPool(config.id);
    const needRefresh =
        existing &&
        (existing.config.type !== config.type ||
            existing.config.duckDbPolicy !== config.duckDbPolicy ||
            existing.config.path !== config.path ||
            (config.configVersion && existing.config.configVersion !== config.configVersion) ||
            (config.updatedAt && existing.config.updatedAt !== config.updatedAt) ||
            JSON.stringify(existing.config.options ?? {}) !== JSON.stringify(config.options ?? {}) ||
            !isSqlAuditConnectionSnapshotCurrent(existing, auditSnapshot));

    if (needRefresh) {
        await destroyDriverPool(config.id);
    }

    return patchDriverPoolForSqlAudit(await ensureDriverPool(config), auditSnapshot);
}

export async function ensureConnectionPoolForUser(userId: string, organizationId: string, connectionId: string, identityId?: string | null) {
    if (!isDesktopRuntime()) {
        const scope = await currentSourceScope(await getDBService(), organizationId, userId);
        if (scope && !scope.read.includes(connectionId)) throw new DatabaseError('Data source access denied.', 403);
    }
    return ensureConnectionPoolForOrganization(organizationId, connectionId, identityId);
}

// Background services use organization-owned credentials, without a browser session.
export async function ensureConnectionPoolForOrganization(organizationId: string, connectionId: string, identityId?: string | null) {
    const db = await getDBService();
    const record = await db.connections.getById(organizationId, connectionId).then(item => (item ? withLocalFilesSchema(organizationId, item) : item));

    if (!record) {
        throw createConnectionError(CONNECTION_ERROR_CODES.notFound);
    }

    const resolvedRecord = withCredentiallessDefaultIdentity(record);
    const identity = pickConnectionIdentity(resolvedRecord.identities, identityId ?? null);
    if (!identity) {
        throw createConnectionError(CONNECTION_ERROR_CODES.missingIdentity);
    }

    const identitySecrets = identity.id
        ? await db.connections.getIdentityPlainSecrets(organizationId, identity.id)
        : { password: null, privateKey: null, privateKeyPassphrase: null };

    const sshSecrets = await db.connections.getSshPlainSecrets(organizationId, resolvedRecord.connection.id);
    const sshConfig: SshWithSecrets | null = resolvedRecord.ssh
        ? { ...resolvedRecord.ssh, ...(sshSecrets ?? {}) }
        : sshSecrets
          ? ({ enabled: true, ...sshSecrets } as SshWithSecrets)
          : null;
    const tlsSecrets = await db.connections.getTlsPlainSecrets(organizationId, resolvedRecord.connection.id);
    const tlsConfig: TlsWithSecrets | null = resolvedRecord.tls ? { ...resolvedRecord.tls, ...(tlsSecrets ?? {}) } : null;

    const config = buildStoredConnectionConfig(
        resolvedRecord.connection,
        { ...identity, ...identitySecrets },
        sshConfig,
        tlsConfig,
        code => createConnectionError(code as ConnectionErrorCode),
        organizationId,
    );
    const auditSnapshot = createSqlAuditConnectionSnapshot(resolvedRecord, identity);
    const entry = await ensurePoolWithLatest(config, auditSnapshot);

    return { entry: patchDriverPoolForSqlAudit(entry, auditSnapshot), config, identity };
}

export function mapNamesToLabelValue(names: string[]) {
    return (names ?? []).map(name => ({ label: name, value: name }));
}
