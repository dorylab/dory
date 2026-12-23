import type { BaseConnection } from '@dory/drivers/core';
import { listWorkWriteDatabases } from '@dory/drivers/work-writes';
import { getSqlAuditConnectionSnapshot } from '@/lib/server/sql-audit';

export async function verifiedWriteDatabases(driver: BaseConnection, connectionId: string, selected?: string[]) {
    const snapshot = getSqlAuditConnectionSnapshot(driver);
    if (!snapshot || snapshot.connectionId !== connectionId || driver.config.id !== connectionId) throw new Error('Unverified write identity.');
    const config = driver.config;
    const blocked = config.options?.managedBy === 'local-files' || config.options?.readOnly || config.options?.readonly || config.options?.access_mode === 'READ_ONLY';
    return { snapshot, databases: blocked ? [] : await listWorkWriteDatabases(driver, selected) };
}
