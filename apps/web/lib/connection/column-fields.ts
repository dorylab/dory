export type ColumnField = { name: string; type: string; children?: ColumnField[] };
export type ColumnSample = { fields: ColumnField[]; sampleCount: number; truncated: boolean };
export const sampleLimit = 50;
const maxDepth = 5;
const maxFields = 100;

export function columnKind(native: string) {
    const type = native.trim().replace(/^(?:(?:Nullable|LowCardinality)\(\s*)+/i, '');
    if (/^(?:vector|halfvec)\b|^(?:float\d*|double|real)\s*\[\d+\]$/i.test(type)) return 'vector';
    if (/\[\d*\]$|^(array|list)\b/i.test(type)) return 'array';
    if (/^variant\b/i.test(type)) return 'variant';
    if (/^(jsonb?|object)\b/i.test(type)) return 'json';
    if (/^(struct|tuple|row)\b/i.test(type)) return 'struct';
    if (/^(?:u?(?:(?:tiny|small|medium|big|huge)?int(?:eger)?\d*)|number|float\d*|real|double|numeric|decimal\d*)\b/i.test(type)) return 'number';
    if (/^bool/i.test(type)) return 'boolean';
    if (/^(date|time|interval|year)/i.test(type)) return 'time';
    if (/^(?:\w*blob|bytea|varbinary|binary|raw|bytes)\b/i.test(type)) return 'binary';
    if (/^(?:n?(?:var)?char\d*|string|text|uuid|fixedstring|(?:large)?utf8)\b/i.test(type)) return 'text';
    return 'unknown';
}

export function isSampledColumn(type: string) {
    const kind = columnKind(type);
    return kind === 'variant' || kind === 'json';
}

// Split on top-level commas only. Quoted names may contain doubled quotes or commas.
export function structFields(native: string): ColumnField[] {
    const body = /^(?:struct|tuple|row)\s*[(<]([\s\S]*)[)>]$/i.exec(native.trim())?.[1];
    if (!body) return [];
    const fields: ColumnField[] = [];
    let start = 0,
        depth = 0,
        quote = '';
    for (let i = 0; i <= body.length; i++) {
        const ch = body[i];
        if (quote) {
            if (ch === quote) {
                if (body[i + 1] === quote) i++;
                else quote = '';
            }
        } else if (ch === '"' || ch === "'" || ch === '\x60') quote = ch;
        else if (ch === '(' || ch === '<') depth++;
        else if (ch === ')' || ch === '>') depth--;
        else if ((ch === ',' || i === body.length) && depth === 0) {
            const member = body.slice(start, i).trim();
            const pair = /^(?:"((?:""|[^"])*)"|\x60((?:\x60\x60|[^\x60])*)\x60|([^\s:]+))(?:\s*:\s*|\s+)(.+)$/.exec(member);
            if (pair) fields.push({ name: (pair[1] ?? pair[2] ?? pair[3]).replace(/(["\x60])\1/g, '$1'), type: pair[4] });
            else if (member) fields.push({ name: String(fields.length + 1), type: member });
            start = i + 1;
        }
    }
    return quote || depth ? [] : fields;
}

// Keep sampled values server-side. Maps also handle user keys such as "__proto__".
type Branch = Map<string, { type: string; children: Branch }>;
export function inferColumnFields(rows: unknown[]): ColumnSample {
    const root: Branch = new Map();
    let truncated = rows.length > sampleLimit;
    let budget = 20000;
    function visit(branch: Branch, value: unknown, depth: number) {
        if (!value || typeof value !== 'object') return;
        if (depth >= maxDepth || budget <= 0) {
            truncated = true;
            return;
        }
        for (const key in value) {
            if (!Object.hasOwn(value, key)) continue;
            if (--budget < 0) {
                truncated = true;
                break;
            }
            const name = Array.isArray(value) ? '[*]' : key;
            if (name.length > 512 || (!branch.has(name) && branch.size >= maxFields)) {
                truncated = true;
                continue;
            }
            const item = (value as Record<string, unknown>)[key];
            const type = item == null ? 'NULL' : Array.isArray(item) ? 'ARRAY' : typeof item === 'number' && Number.isInteger(item) ? 'INTEGER' : (typeof item).toUpperCase();
            let field = branch.get(name);
            if (!field) {
                field = { type, children: new Map() };
                branch.set(name, field);
            } else if (field.type === 'NULL') field.type = type;
            else if (type !== 'NULL' && field.type !== type) field.type = 'Mixed';
            visit(field.children, item, depth + 1);
        }
    }
    const sample = rows.slice(0, sampleLimit);
    for (let value of sample) {
        if (typeof value === 'string') {
            if (!/^\s*[\[{]/.test(value)) continue;
            if (value.length > 1024 * 1024) {
                truncated = true;
                continue;
            }
            try {
                value = JSON.parse(value);
            } catch {
                continue;
            }
        }
        visit(root, value, 0);
    }
    function fields(branch: Branch): ColumnField[] {
        return Array.from(branch, ([name, node]) => ({ name, type: node.type, ...(node.children.size ? { children: fields(node.children) } : {}) }));
    }
    return { fields: fields(root), sampleCount: sample.length, truncated };
}
