import { count, inArray } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import {
    appBackendAiGrants,
    appBackendBindings,
    appBackendDocuments,
    appBackendPolicy,
    appConnections,
    appDirectories,
    connectionAppViews,
    connectionAppViewStates,
} from '../../schemas';

export const retiredAppIds = ['dory.discover', 'dory.lancedb-studio'];

// Deliberately excludes audit, saved queries, SQL tabs and built-in connections.
// Binding grants, plugin tags and driver view state cascade from their parents.
const tables = { appBackendPolicy, appBackendAiGrants, appBackendBindings, appBackendDocuments, connectionAppViewStates, connectionAppViews, appConnections, appDirectories };

export function resetPrivateAppRows(db: PostgresDBClient, apply = false) {
    return db.transaction(async tx => {
        const affected: Record<string, number> = {};
        for (const [name, table] of Object.entries(tables)) {
            const scoped = inArray(table.appId, retiredAppIds);
            const [result] = await tx.select({ total: count() }).from(table).where(scoped);
            affected[name] = result.total;
            if (apply && result.total) await tx.delete(table).where(scoped);
        }
        return affected;
    });
}
