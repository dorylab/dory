import type { SnapshotSource } from './snapshot-draft';

function csvCell(value: unknown) {
    let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    // Text supplied by a driver must remain literal in spreadsheet applications.
    if (typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/u.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

// Plugin results are bounded, inline rows. They have no server-side artifact ID.
export function pluginResultDownload(
    format: 'csv' | 'json',
    result: {
        columns: string[];
        rows: Record<string, unknown>[];
        sources?: SnapshotSource[];
        more: boolean;
        ms?: number | null;
    },
) {
    const { columns, rows } = result;
    const values = rows.map(row => columns.map(name => row[name]));
    const content = format === 'json' ? JSON.stringify({ ...result, rows: values }) : [columns, ...values].map(row => row.map(csvCell).join(',')).join('\r\n');
    return { filename: 'query-results.' + format, content };
}
