import { ActionError } from '@dory/actions';
import type { DriverType } from '@dory/drivers/types';
import { isPostgresFamilyConnectionType } from '@dory/drivers/types';

import { isReadOnlyQuery } from '@/app/api/utils/sql-readonly';
import { isReadOnlyPostgresStatement } from '@/lib/server/postgres-sql-safety';
import { splitSqlStatements } from '@/lib/server/sql-splitter';

export const PRODUCTION_ENVIRONMENT = 'prod';
export const PRODUCTION_WRITE_BLOCKED_REASON = 'ProductionWriteBlocked';

export function isProductionEnvironment(environment?: string | null): boolean {
    return environment === PRODUCTION_ENVIRONMENT;
}

export function productionWriteError(): ActionError {
    return new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Production connections are read-only. Write and DDL statements are blocked.', {
        status: 403,
        details: { reason: PRODUCTION_WRITE_BLOCKED_REASON },
    });
}

export async function getProductionReadonlySqlStatements(sqlText: string, driverType: DriverType): Promise<string[]> {
    const statements = (await splitSqlStatements(sqlText, driverType)).map(statement => statement.trim()).filter(Boolean);
    for (const statement of statements) {
        const readonly = isPostgresFamilyConnectionType(driverType) ? await isReadOnlyPostgresStatement(statement) : isReadOnlyQuery(statement);
        if (!readonly) throw productionWriteError();
    }
    return statements;
}
