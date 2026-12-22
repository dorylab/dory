import type { CandidatePreview, ImportDecision, ImportEdits, ImportIssue, ImportSource } from '@dory/shared/types/connection-import';
import type { ConnectionListItem } from '@dory/shared/types/connections';

export const names: Record<ImportSource, string> = {
    tableplus: 'TablePlus',
    sequelace: 'Sequel Ace',
    dbeaver: 'DBeaver',
    datagrip: 'DataGrip',
    beekeeper: 'Beekeeper Studio',
    navicat: 'Navicat',
};
export interface Choice {
    edits?: ImportEdits;
    checked?: boolean;
}
export type Choices = Record<string, Choice>;
export const isLocal = (type: string | null) => type === 'sqlite' || type === 'duckdb';
function key(type: string | null, host: string, port: number, database: string, username: string, path: string, ssh?: { host: string; port: number; username: string }) {
    if (isLocal(type)) return path ? JSON.stringify([type, /^[a-z]:\\/i.test(path) ? path.toLowerCase().replace(/\\/g, '/') : path]) : null;
    if (!host || !username || !port) return null;
    return JSON.stringify([type, host.toLowerCase(), port, database, username, ssh?.host.toLowerCase(), ssh?.port, ssh?.username]);
}
function savedKeys(list: ConnectionListItem[]) {
    const values = new Set<string>();
    for (const { connection: c, identities, ssh: s } of list) {
        const ssh = s?.enabled ? { host: s.host ?? '', port: s.port ?? 22, username: s.username ?? '' } : undefined;
        for (const identity of identities.length ? identities : [null]) {
            const value = key(c.type, c.host ?? '', c.httpPort ?? c.port ?? 0, identity?.database ?? c.database ?? '', identity?.username ?? '', c.path ?? '', ssh);
            if (value) values.add(value);
        }
    }
    return values;
}
function edited(item: CandidatePreview, edits: ImportEdits) {
    const { sshHost, sshPort, sshUsername, ...connection } = edits;
    const ssh = item.ssh ? { ...item.ssh, host: sshHost ?? item.ssh.host, port: sshPort ?? item.ssh.port, username: sshUsername ?? item.ssh.username } : undefined;
    return { ...item, ...connection, ssh };
}
const validPort = (value: number) => Number.isInteger(value) && value > 0 && value <= 65535;
function blocked(item: CandidatePreview): ImportIssue | undefined {
    if (item.issue) return item.issue;
    if (item.requiredFiles.length) return 'files';
    if (!item.name.trim()) return 'required';
    if (isLocal(item.type)) return item.path ? undefined : 'files';
    if (!item.host.trim() || !item.username.trim() || !validPort(item.port)) return 'required';
    if (item.ssh && (!item.ssh.host.trim() || !item.ssh.username.trim() || !validPort(item.ssh.port))) return 'required';
    if (item.type === 'oracle' && !item.database.trim()) return 'required';
}
function uniqueName(name: string, taken: Set<string>) {
    if (!taken.has(name)) return name;
    let index = 1;
    while (taken.has(name + ' copy' + (index === 1 ? '' : ' ' + index))) index++;
    return name + ' copy' + (index === 1 ? '' : ' ' + index);
}

export function review(items: CandidatePreview[], choices: Choices, existing: ConnectionListItem[]) {
    const used = savedKeys(existing);
    const taken = new Set(existing.map(entry => entry.connection.name));
    const groups = new Map<string, CandidatePreview[]>();
    const prepared = items.map(original => {
        const choice = choices[original.id] ?? {};
        const item = edited(original, choice.edits ?? {});
        const target = key(item.type, item.host.trim(), item.port, item.database.trim(), item.username.trim(), item.path ?? '', item.ssh);
        const reason = blocked(item);
        if (target && !reason) {
            const group = groups.get(target) ?? [];
            group.push(item);
            groups.set(target, group);
        }
        return { item, choice, target, reason };
    });
    const conflicts = new Set<string>();
    const signature = (row: CandidatePreview) => JSON.stringify([row.ssh, row.tls, row.options]);
    for (const [target, entries] of groups) {
        const first = signature(entries[0]);
        if (entries.some(other => signature(other) !== first)) conflicts.add(target);
    }
    return prepared.map(({ item, choice, target, reason }) => {
        const group = target ? (groups.get(target) ?? []) : [];
        const saved = !!target && used.has(target);
        const conflict = !reason && !!target && conflicts.has(target);
        const duplicate = saved || (!conflict && group.length > 1 && group[0].id !== item.id);
        const selected = !reason && (choice.checked ?? (!conflict && !duplicate));
        const name = uniqueName(item.name.trim(), taken);
        if (selected) taken.add(name);
        const decision: ImportDecision = { id: item.id, edits: { ...choice.edits, name }, separate: duplicate || conflict };
        return { item, reason, conflict, duplicate, selected, decision, group: conflict ? group : [], name };
    });
}
export type ReviewRow = ReturnType<typeof review>[number];
