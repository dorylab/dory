import type { ResultSet } from '@getdory/app-protocol';

// Persist the origin across wizard reloads without adding a separate import state store.
export function resultSourceName(runId: string) {
    return 'dory-results-' + runId + '.ndjson';
}

export function resultSourceFile(runId: string, { columns, rows }: ResultSet) {
    const lines = rows.map(row => JSON.stringify(Object.fromEntries(columns.map(key => [key, Object.hasOwn(row, key) ? row[key] : null]))));
    return new File([lines.join('\n')], resultSourceName(runId), { type: 'application/x-ndjson' });
}
