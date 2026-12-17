import { chmod, link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ResultFile, ResultSet } from '@getdory/app-protocol';
import { writeResultDatabase } from '@dory/drivers/database';

function csvField(value: unknown) {
    let text = String(value ?? '');
    if (typeof value === 'string' && /^(?:\s*[=+@-]|[\t\r\n])/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
}
function csv({ columns, rows }: ResultSet) {
    const lines = [columns, ...rows.map(row => columns.map(key => (Object.hasOwn(row, key) ? row[key] : null)))];
    return '\uFEFF' + lines.map(line => line.map(csvField).join(',')).join('\r\n') + '\r\n';
}
export async function saveResultFile(destination: string, input: ResultFile, signal: AbortSignal) {
    if (!path.isAbsolute(destination) || path.extname(destination).toLowerCase() !== '.' + input.format) throw Error('INVALID_REQUEST');
    signal.throwIfAborted();
    const staging = await mkdtemp(path.join(path.dirname(destination), '.dory-results-'));
    try {
        const file = path.join(staging, 'result.' + input.format);
        if (input.format === 'csv' || input.format === 'json') {
            await writeFile(file, input.format === 'csv' ? csv(input.result) : JSON.stringify(input.result.rows, null, 2), { mode: 0o600, flag: 'wx', signal });
        } else {
            await writeResultDatabase(file, input, signal);
            await chmod(file, 0o600);
        }
        signal.throwIfAborted();
        // Publishing a completed file by hard link is atomic and fails on any existing destination.
        await link(file, destination);
    } finally {
        await rm(staging, { force: true, recursive: true });
    }
}
