import { useMemo, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Braces, FileText, ScanEye, Download, FileDigit, ImageIcon, Music, Video } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { DeferredCell, rawCellValue } from '@/lib/client/result-grid';
import { formatBytes } from '../../utils/format';
import { formatValue } from '../utils';
import { Media } from './media';
import { inlineLimit, isVariant, variantTypeKey, resolvePreview, vectorPoints, vectorStats, type CellRendererContext, type CellRendererKind, type Preview } from './model';

const MarkdownPreview = dynamic(() => import('./markdown'));

function JsonNode({ value, label, root = false }: { value: unknown; label?: string; root?: boolean }) {
    const [open, setOpen] = useState(root);
    const [limit, setLimit] = useState(50);
    const t = useTranslations('SqlConsole.VTable.Display');
    const key = label === undefined ? null : <span className="text-muted-foreground">{label} · </span>;
    if (value === null || typeof value !== 'object')
        return (
            <div>
                {key}
                {JSON.stringify(value)}
            </div>
        );
    const keys = Object.keys(value);
    return (
        <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer">
                {key}
                {Array.isArray(value) ? '[' + keys.length + ']' : '{' + keys.length + '}'}
            </summary>
            {open && (
                <div className="ml-1 border-l pl-3">
                    {keys.slice(0, limit).map(k => (
                        <JsonNode key={k} label={k} value={(value as Record<string, unknown>)[k]} />
                    ))}
                    {keys.length > limit && (
                        <button type="button" className="text-primary" onClick={() => setLimit(limit + 50)}>
                            {t('More')}
                        </button>
                    )}
                </div>
            )}
        </details>
    );
}

function Vector({ values, compact }: { values: number[]; compact: boolean }) {
    const t = useTranslations('SqlConsole.VTable.Display');
    const stats = useMemo(() => vectorStats(values), [values]);
    const width = compact ? 64 : 640;
    const height = compact ? 22 : 180;
    const points = useMemo(() => vectorPoints(values, stats.min, stats.max, width, height), [values, stats, width, height]);
    const chart = (
        <svg
            viewBox={'0 0 ' + width + ' ' + height}
            preserveAspectRatio="none"
            className={compact ? 'h-5 min-w-5 flex-1 text-primary' : 'h-36 w-full rounded border bg-muted/30 p-2 text-primary'}
            aria-hidden
        >
            <polyline fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.4" points={points} />
        </svg>
    );
    const label = (
        <span className="shrink-0 tabular-nums">
            {values.length}D <span className="text-muted-foreground">‖v‖ {Number(stats.norm.toPrecision(5))}</span>
        </span>
    );
    if (compact)
        return (
            <>
                {label}
                {chart}
            </>
        );
    return (
        <div className="space-y-3">
            {label}
            {chart}
            <dl className="grid grid-cols-3 gap-2">
                {(['min', 'max', 'mean'] as const).map(k => (
                    <div key={k}>
                        <dt className="text-xs text-muted-foreground">{t(k)}</dt>
                        <dd className="tabular-nums">{Number(stats[k].toPrecision(7))}</dd>
                    </div>
                ))}
            </dl>
            <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(values)}</pre>
        </div>
    );
}

type CellRenderer = (preview: Preview, ctx: CellRendererContext, open?: () => void) => ReactNode;
const fileRenderer: CellRenderer = (preview, ctx, open) => 'source' in preview && <Media file={preview} name={ctx.column.name} open={open} />;
const renderers: Record<CellRendererKind, CellRenderer> = {
    raw: (_, ctx) => <pre className="whitespace-pre-wrap break-all">{formatValue(rawCellValue(ctx.value))}</pre>,
    variant: (preview, _, open) => preview.kind === 'variant' && <span className={open ? 'truncate' : 'whitespace-pre-wrap break-all'}>{preview.text}</span>,
    image: fileRenderer,
    audio: fileRenderer,
    video: fileRenderer,
    binary: fileRenderer,
    vector: (p, _, open) => p.kind === 'vector' && <Vector values={p.values} compact={!!open} />,
    markdown: (p, _, open) => {
        if (p.kind !== 'markdown') return null;
        if (!open) return <MarkdownPreview text={p.text} />;
        const line = p.text.trimStart().slice(0, 256).split('\n')[0];
        return (
            <>
                <FileText size={14} className="shrink-0 text-muted-foreground" />
                <span className={/^#|^\*\*/.test(line) ? 'truncate font-semibold' : 'truncate'}>{line.replace(/^#{1,6}\s+|\*\*/g, '')}</span>
            </>
        );
    },
    json: (p, ctx, open) => {
        if (p.kind !== 'json') return null;
        if (!open)
            return (
                <div className="break-all font-mono text-xs leading-6">
                    <JsonNode value={p.data} root />
                </div>
            );
        const count = Object.keys(p.data).length;
        return (
            <>
                <Braces size={14} className="shrink-0 text-muted-foreground" />
                <span className="shrink-0 tabular-nums">{Array.isArray(p.data) ? '[' + count + ']' : '{' + count + '}'}</span>
                <span className="truncate text-muted-foreground">{formatValue(ctx.value).slice(0, 128)}</span>
            </>
        );
    },
};

export function DeferredSummary({ cell, open, context }: { cell: DeferredCell; open: () => void; context: CellRendererContext }) {
    const t = useTranslations('SqlConsole.VTable.Display');
    const { binary, prefix, bytes, column } = cell.info;
    const preview = resolvePreview({ ...context, value: prefix, column: binary ? { name: column, logicalType: 'binary' } : context.column });
    const file = 'source' in preview && 'data' in preview.source ? preview : undefined;
    const Icon = file ? { image: ImageIcon, audio: Music, video: Video, binary: FileDigit }[file.kind] : ScanEye;
    let label = t('LoadValue');
    if (context.mode !== 'auto') label = t(context.mode);
    else if (file) label = file.extension.toUpperCase();
    else if (binary) label = t('binary');
    else if (preview.kind === 'markdown') label = /^#{1,6}\s+([^\r\n]+)/.exec(prefix)?.[1] ?? t('markdown');
    else if (/vector|(?:float|double|real)\[\d+\]/i.test(context.column.databaseType ?? '')) label = t('vector');
    else if (/^\s*[\[{]/.test(prefix)) label = t('json');
    return (
        <span data-renderer="deferred" className="flex w-full min-w-0 items-center gap-2 text-xs">
            <button
                type="button"
                className="flex items-center gap-2 min-w-0 hover:text-primary"
                disabled={cell.pending}
                title={cell.pending ? t('LoadingValue') : t('LoadValue')}
                onClick={e => {
                    if (!e.shiftKey && !e.metaKey && !e.ctrlKey) open();
                }}
            >
                <Icon size={15} className="shrink-0 text-muted-foreground" />
                <span className="truncate">
                    {label} · {formatBytes(bytes)}
                </span>
            </button>
            {binary && !cell.pending && (
                <a
                    href={cell.url}
                    download={column + '.' + (file?.extension ?? 'bin')}
                    className="shrink-0 hover:text-primary"
                    aria-label={t('Download')}
                    onMouseDown={e => e.stopPropagation()}
                >
                    <Download size={15} />
                </a>
            )}
        </span>
    );
}

export function CellContent({ value, column, mode, open, canEdit, editable }: CellRendererContext & { open: () => void; canEdit: boolean; editable: boolean }) {
    const preview = useMemo(() => (value instanceof DeferredCell ? value : resolvePreview({ value, column, mode })), [value, column, mode]);
    const t = useTranslations('SqlConsole.VTable.Display');
    if (preview instanceof DeferredCell) return <DeferredSummary cell={preview} context={{ value, column, mode }} open={open} />;
    if (preview.kind === 'raw') {
        if (!canEdit && typeof value === 'string' && value.length > inlineLimit && mode !== 'raw')
            return (
                <button type="button" className="truncate" onClick={open}>
                    {t('Preview')} · {value.slice(0, 96)}…
                </button>
            );
        return (
            <span className={editable && value == null ? 'truncate font-mono text-xs italic text-muted-foreground' : 'block min-w-0 w-full truncate'}>
                {editable && value == null ? 'NULL' : formatValue(value).slice(0, 2048)}
            </span>
        );
    }
    // Editable text keeps its normal selection and double-click target.
    if (canEdit && !('source' in preview))
        return (
            <span className="flex w-full min-w-0 items-center gap-2 text-xs" data-renderer={preview.kind}>
                <button type="button" className="shrink-0 text-primary" aria-label={t('Preview')} onClick={open} onDoubleClick={e => e.stopPropagation()}>
                    <ScanEye size={15} />
                </button>
                {renderers[preview.kind](preview, { value, column, mode }, open)}
            </span>
        );
    const content = renderers[preview.kind](preview, { value, column, mode }, open);
    return (
        <span
            data-renderer={preview.kind}
            className="flex min-w-0 w-full items-center gap-2 text-xs"
            onKeyDown={e => {
                if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
            }}
            onDoubleClick={e => {
                if (!canEdit) e.stopPropagation();
            }}
            onMouseDown={e => {
                if ((e.target as HTMLElement).closest('input,a,button[aria-label]')) e.stopPropagation();
            }}
        >
            {'source' in preview ? (
                content
            ) : (
                <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 text-left hover:text-primary"
                    onClick={e => {
                        if (!e.shiftKey && !e.metaKey && !e.ctrlKey) open();
                    }}
                >
                    {content}
                </button>
            )}
        </span>
    );
}

export function CellDetail({ context }: { context: CellRendererContext }) {
    const t = useTranslations('SqlConsole.VTable.Display');
    const [tab, setTab] = useState('preview');
    const preview = useMemo(() => resolvePreview(context, true), [context]);
    if (preview.kind === 'raw') return renderers.raw(preview, context);
    return (
        <>
            {isVariant(context) && <div className="mb-2 text-xs text-muted-foreground">{t('VariantPreview', { type: t(variantTypeKey(preview)) })}</div>}
            <Tabs value={tab} onValueChange={setTab} className="mb-3">
                <TabsList>
                    <TabsTrigger value="preview">{t('Preview')}</TabsTrigger>
                    {preview.kind === 'json' && <TabsTrigger value="json">JSON</TabsTrigger>}
                    <TabsTrigger value="raw">{t('raw')}</TabsTrigger>
                </TabsList>
            </Tabs>
            {tab === 'raw' ? (
                renderers.raw(preview, context)
            ) : tab === 'json' && preview.kind === 'json' ? (
                <pre className="whitespace-pre-wrap break-all">{JSON.stringify(preview.data, null, 2)}</pre>
            ) : (
                renderers[preview.kind](preview, context)
            )}
        </>
    );
}
