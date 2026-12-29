import { createHash } from 'node:crypto';
import type { KnowledgeFieldChange, KnowledgeInspection, KnowledgeTableObservation, KnowledgeTableSchema, SchemaEvidence } from '@dory/shared/types/knowledge-document-draft';

type Table = SchemaEvidence['tables'][number];
type Change = KnowledgeFieldChange;

function authoritative(schema: KnowledgeTableSchema) {
    return schema.origin === 'declared' && schema.coverage === 'complete';
}

export function compareKnowledgeTable(database: string, before: Pick<Table, 'name' | 'schema'>, current?: KnowledgeTableSchema): Change[] {
    const prior = before.schema;
    const ref = { database, table: before.name };
    const unknown: Change = { ...ref, field: '', kind: 'unknown' };
    if (!prior || !current || !current.columns.length || current.access !== prior.access) return [unknown];
    const old = new Map(prior.columns.map(c => [c.name, c]));
    const now = new Map(current.columns.map(c => [c.name, c]));
    const changes: Change[] = [];
    for (const [field, c] of now) {
        const prev = old.get(field);
        if (!prev) changes.push({ ...ref, field, kind: 'added', after: c.type });
        else if (c.type && prev.type && prev.type !== c.type) changes.push({ ...ref, field, kind: 'changed', before: prev.type, after: c.type });
    }
    const missing = prior.columns.filter(c => !now.has(c.name));
    if (authoritative(prior) && authoritative(current)) {
        for (const c of missing) changes.push({ ...ref, field: c.name, kind: 'removed', before: c.type });
    } else if (missing.length) changes.push(unknown);
    return changes;
}

export function tableKey(database: string, name: string) {
    return JSON.stringify([database, name]);
}

export function compareEvidence(evidence: SchemaEvidence, inspection: KnowledgeInspection) {
    const observed = new Map(inspection.current.map(item => [tableKey(item.database, item.name), item.schema]));
    return evidence.tables.flatMap(table => compareKnowledgeTable(evidence.database, table, observed.get(tableKey(evidence.database, table.name))));
}

export function updatedEvidence(evidence: SchemaEvidence, observations: KnowledgeTableObservation[]): SchemaEvidence {
    return {
        ...evidence,
        tables: evidence.tables.map(table => {
            const current = observations.find(t => t.database === evidence.database && t.name === table.name)?.schema;
            const previous = table.schema;
            if (!current || !previous || current.access !== previous.access) return table;
            // Partial metadata can add known fields but never remove earlier evidence.
            const columns = new Map(previous.columns.map(c => [c.name, c]));
            for (const column of current.columns) columns.set(column.name, column);
            const schema = authoritative(current) && authoritative(previous) ? current : { ...current, coverage: 'partial' as const, columns: [...columns.values()] };
            return { name: table.name, schema, digest: createHash('sha256').update(JSON.stringify(schema)).digest('hex') };
        }),
    };
}

function literal(value: string) {
    return value.replace(/[\r\n]/g, ' ').replace(/[\\`*_{}\[\]()<>#!|~]/g, '\\$&');
}

// Only patch generated field rows. Preserve user prose, comments, and custom Markdown layouts.
export function updateSchemaMarkdown(original: string, fields: Change[]) {
    const lines = original.split('\n');
    for (const change of fields) {
        if (change.kind === 'unknown') continue;
        const title = '### ' + literal(change.table);
        const start = lines.indexOf(title);
        if (start < 0 || start !== lines.lastIndexOf(title)) continue;
        const boundary = lines.findIndex((line, i) => i > start && /^#{1,3} /.test(line));
        const separator = lines.findIndex((line, i) => i > start && (boundary === -1 || i < boundary) && line === '| --- | --- | --- | --- | --- |');
        if (separator === -1) continue;
        let end = separator + 1;
        const prefix = '| ' + literal(change.field) + ' | ';
        let row = -1;
        while (lines[end]?.startsWith('| ')) {
            if (lines[end].startsWith(prefix)) row = end;
            end++;
        }
        if (change.kind === 'added' && row === -1) lines.splice(end, 0, prefix + literal(change.after || '—') + ' | ? | ? | — |');
        if (row !== -1 && lines[row].startsWith(prefix + literal(change.before || '—') + ' | ')) {
            if (change.kind === 'removed') lines.splice(row, 1);
            if (change.kind === 'changed') lines[row] = prefix + literal(change.after || '—') + lines[row].slice((prefix + literal(change.before || '—')).length);
        }
    }
    return lines.join('\n');
}
