export const modes = ['auto', 'raw', 'vector', 'image', 'audio', 'video', 'json', 'variant', 'markdown', 'binary'] as const;
export type DisplayMode = (typeof modes)[number];
export type CellRendererKind = Exclude<DisplayMode, 'auto'>;
export type CellRendererContext = {
    value: unknown;
    column: { name: string; type?: string | null; databaseType?: string; logicalType?: string };
    mode: DisplayMode;
};
type MediaKind = 'image' | 'audio' | 'video';
export type FileCell = {
    kind: MediaKind | 'binary';
    mime: string;
    extension: string;
    source: { url: string } | { data: string | Uint8Array; size: number };
};
export type Preview =
    | { kind: 'variant'; text: string; scalarType: 'NULL' | 'STRING' | 'BOOLEAN' | 'NUMBER' }
    | { kind: 'raw' }
    | { kind: 'vector'; values: number[] }
    | { kind: 'json'; data: object }
    | { kind: 'markdown'; text: string }
    | FileCell;

const mediaTypes: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    bmp: 'image/bmp',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    ogv: 'video/ogg',
    pdf: 'application/pdf',
    zip: 'application/zip',
    gz: 'application/gzip',
    bin: 'application/octet-stream',
};

function signature(bytes: Uint8Array) {
    const s = String.fromCharCode(...bytes.subarray(0, 32));
    if (s.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
    if (s.startsWith('\xff\xd8\xff')) return 'jpg';
    if (/^GIF8[79]a/.test(s)) return 'gif';
    if (s.startsWith('RIFF')) {
        if (s.slice(8, 12) === 'WEBP') return 'webp';
        if (s.slice(8, 12) === 'WAVE') return 'wav';
    }
    if (s.startsWith('OggS')) return 'ogg';
    if (s.startsWith('fLaC')) return 'flac';
    if (s.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 0xfe) === 0xfa)) return 'mp3';
    if (s.startsWith('\x1aE\xdf\xa3')) return 'webm';
    if (s.slice(4, 8) === 'ftyp') {
        const brand = s.slice(8, 12);
        if (brand === 'avif' || brand === 'avis') return 'avif';
        if (brand === 'M4A ') return 'm4a';
        return brand === 'qt  ' ? 'mov' : 'mp4';
    }
    if (s.startsWith('%PDF-')) return 'pdf';
    if (s.startsWith('PK\x03\x04')) return 'zip';
    if (s.startsWith('\x1f\x8b\x08')) return 'gz';
}

export function decodeBytes(data: string | Uint8Array, limit?: number) {
    if (typeof data !== 'string') return data.subarray(0, limit);
    const prefix = limit ? data.slice(0, Math.ceil(limit / 3) * 4) : data;
    return Uint8Array.from(atob(prefix), ch => ch.charCodeAt(0)).subarray(0, limit);
}

function mediaKind(ext: string | undefined): MediaKind | undefined {
    const kind = ext && mediaTypes[ext]?.split('/')[0];
    if (kind === 'image' || kind === 'video' || kind === 'audio') return kind;
}

function filePreview(value: string | Uint8Array, mode: DisplayMode, binary: boolean): FileCell | undefined {
    const forced = mode === 'image' || mode === 'audio' || mode === 'video' ? mode : undefined;
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
        if (mode === 'binary') return;
        try {
            const url = new URL(value);
            if (url.username || url.password) return;
            const ext = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
            const kind = forced ?? mediaKind(ext);
            if (kind) return { kind, source: { url: url.href }, mime: (ext && mediaTypes[ext]) || '', extension: ext || kind };
        } catch {
            return;
        }
        return;
    }

    let data = value;
    let declared: string | undefined;
    if (typeof data === 'string') {
        const header = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(data);
        if (header) {
            declared = Object.keys(mediaTypes).find(ext => mediaTypes[ext] === header[1].toLowerCase());
            data = data.slice(header[0].length);
        }
        if (!binary && !header && mode === 'auto' && (data.length < 8 || !/^[a-z0-9+/]{6}/i.test(data))) return;
        if (data.length % 4 || !/^[a-z0-9+/]*={0,2}$/i.test(data)) return;
    }
    const detected = signature(decodeBytes(data, 32));
    const ext = detected ?? declared ?? 'bin';
    if (!detected && !declared && !binary && mode === 'auto') return;
    const size = typeof data === 'string' ? (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : data.byteLength;
    return { kind: mode === 'binary' ? 'binary' : (forced ?? mediaKind(ext) ?? 'binary'), mime: mediaTypes[ext], extension: ext, source: { data, size } };
}

const raw: Preview = { kind: 'raw' };
export const inlineLimit = 512 * 1024;
export function isVariant({ column, mode }: CellRendererContext) {
    return (
        mode === 'variant' ||
        (mode === 'auto' && [column.databaseType, column.type, column.logicalType].some(type => /^\s*(?:(?:Nullable|LowCardinality)\(\s*)*variant\b/i.test(type ?? '')))
    );
}

export function variantTypeKey(preview: Preview) {
    if (preview.kind === 'variant') return `Types.${preview.scalarType}` as const;
    if (preview.kind === 'json') return Array.isArray(preview.data) ? 'Types.ARRAY' : 'Types.OBJECT';
    return preview.kind;
}

export function resolvePreview(context: CellRendererContext, full = false): Preview {
    if (!isVariant(context)) return resolveValue(context, full);
    let { value } = context;
    if (value == null || value === 'null') return { kind: 'variant', text: 'NULL', scalarType: 'NULL' };
    if (typeof value === 'string' && !full && value.length > inlineLimit) return raw;
    const quoted = typeof value === 'string' && value.startsWith('"');
    if (quoted) {
        try {
            value = JSON.parse(value as string);
        } catch {
            return raw;
        }
    }
    const text = typeof value === 'object' ? '' : String(value);
    if (!quoted) {
        if (text === 'true' || text === 'false') return { kind: 'variant', text, scalarType: 'BOOLEAN' };
        if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text)) return { kind: 'variant', text, scalarType: 'NUMBER' };
    }
    // A Variant(T...) declaration lists possibilities, not the type of this cell.
    const preview = resolveValue({ value, column: { name: '' }, mode: 'auto' }, full);
    if (quoted && (preview.kind === 'vector' || preview.kind === 'json')) return { kind: 'variant', text, scalarType: 'STRING' };
    if (preview.kind !== 'raw') return preview;
    if (!quoted && /^\s*[\[{]/.test(text)) return raw;
    return { kind: 'variant', text, scalarType: 'STRING' };
}

function resolveValue({ value, column, mode }: CellRendererContext, full: boolean): Preview {
    if (mode === 'raw' || value == null) return raw;
    const type = [column.databaseType, column.type, column.logicalType].join(' ').toLowerCase();
    const binary =
        column.logicalType === 'binary' || (!/\b(?:struct|array|map|tuple|list)\b/.test(type) && /\b(blob|binary|varbinary|bytea|raw|tinyblob|mediumblob|longblob)\b/.test(type));
    const auto = mode === 'auto';
    const text = typeof value === 'string' ? value : undefined;
    if (mode === 'markdown' || (auto && /\b(markdown|md)\b/.test(type))) return text ? { kind: 'markdown', text } : raw;
    if ((auto || mode === 'binary' || mode === 'image' || mode === 'video' || mode === 'audio') && (typeof value === 'string' || value instanceof Uint8Array)) {
        const file = filePreview(value, mode, binary || value instanceof Uint8Array);
        if (file) return file;
        if (!auto || binary) return raw;
    }
    if (!auto && mode !== 'json' && mode !== 'vector') return raw;
    let data = value;
    if (value instanceof Float32Array || value instanceof Float64Array) data = Array.from(value);
    if (text !== undefined) {
        const start = text.trimStart();
        if (start.startsWith('[') || start.startsWith('{')) {
            if (!full && text.length > inlineLimit) return raw;
            try {
                data = JSON.parse(text);
            } catch {
                return raw;
            }
        } else if (auto && /^(?:#{1,6} |\x60{3}\w*[\r\n]|[-*] \[[ x]\] )|\*\*[^*\n]+\*\*|(?:^|\n)[-*] .+\n[-*] /m.test(text.slice(0, 2048))) {
            return { kind: 'markdown', text };
        }
    }
    if (!data || typeof data !== 'object' || data instanceof Date) return raw;
    if (mode !== 'json' && Array.isArray(data) && data.length && data.every(Number.isFinite)) {
        const vector =
            /\b(?:vector|halfvec)\b|(?:float\d*|double|real)\s*\[\d+\]/.test(type) ||
            /(?:^|_)(?:embedding|vector|embeddings)(?:_|$)/i.test(column.name) ||
            value instanceof Float32Array ||
            value instanceof Float64Array ||
            (data.length >= 16 && data.some(n => !Number.isInteger(n)));
        if (mode === 'vector' || vector) return { kind: 'vector', values: data };
    }
    return mode === 'vector' ? raw : { kind: 'json', data };
}

export function vectorStats(values: number[]) {
    let min = Infinity,
        max = -Infinity,
        norm = 0,
        sum = 0;
    for (const v of values) {
        min = Math.min(min, v);
        max = Math.max(max, v);
        norm = Math.hypot(norm, v);
        sum += v;
    }
    return { min, max, norm, mean: sum / values.length };
}

export function vectorPoints(values: number[], min: number, max: number, width: number, height: number) {
    const count = Math.min(values.length, width);
    return Array.from({ length: count }, (_, i) => {
        const ratio = i / Math.max(count - 1, 1);
        const value = values[Math.round(ratio * (values.length - 1))];
        return [ratio * width, max === min ? height / 2 : 1 + ((max - value) / (max - min)) * (height - 2)].join(',');
    }).join(' ');
}
