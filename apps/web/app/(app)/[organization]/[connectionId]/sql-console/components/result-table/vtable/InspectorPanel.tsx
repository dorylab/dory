'use client';

import type { VTableInspectorPayload as InspectorPayload } from './type';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { DeferredCell, rawCellValue, resolveRow } from '@/lib/client/result-grid';
import { CellDetail, DeferredSummary } from './renderers';
import { cn } from '@dory/web-utils';
import { PanelRightOpen } from 'lucide-react';
import { useLayoutEffect, useState, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CopyButton } from '@/components/@dory/ui/copy-button';
import { Button } from '@/registry/new-york-v4/ui/button';
import { useTranslations } from 'next-intl';
import { SQL_CONSOLE_OVERLAY_ID } from '../../sql-console-overlay';
import { InspectorFieldEditor, type InspectorCellEditState, type InspectorColumnMeta } from './InspectorFieldEditor';

interface InspectorPanelProps {
    open: boolean;
    setOpen: (open: boolean) => void;
    mode: 'cell' | 'row' | null;
    payload: InspectorPayload;
    portalContainer?: HTMLElement | null;
    position?: 'absolute' | 'fixed';
    rowViewMode: 'table' | 'json';
    setRowViewMode: (m: 'table' | 'json') => void;
    inspectorWidth: number;
    setInspectorWidth: (w: number) => void;
    columnMetas?: InspectorColumnMeta[];
    getCellEditState?: (rowIndex: number, column: string) => InspectorCellEditState;
    onCellChange?: (input: { rowIndex: number; column: string; originalValue: unknown; nextValue: unknown }) => void;
    onRevertCell?: (rowIndex: number, column: string) => void;
    editControls?: ReactNode;
    pendingChangesCount?: number;
    onShowPendingChanges?: () => void;
}

export function InspectorPanel({
    open,
    setOpen,
    mode,
    payload,
    portalContainer,
    position = 'absolute',
    rowViewMode,
    setRowViewMode,
    inspectorWidth,
    setInspectorWidth,
    columnMetas,
    getCellEditState,
    onCellChange,
    onRevertCell,
    editControls,
    pendingChangesCount = 0,
    onShowPendingChanges,
}: InspectorPanelProps) {
    const resizeRef = useRef<{ startX: number; startW: number } | null>(null);
    const [filter, setFilter] = useState('');
    const [defaultPortalContainer, setDefaultPortalContainer] = useState<HTMLElement | null>(null);
    const t = useTranslations('SqlConsole');
    const editorT = useTranslations('TableBrowser.Editor');

    useLayoutEffect(() => {
        if (!open || portalContainer !== undefined) return;
        setDefaultPortalContainer(document.getElementById(SQL_CONSOLE_OVERLAY_ID));
    }, [open, portalContainer]);

    const startResize = (e: React.MouseEvent) => {
        e.preventDefault();
        resizeRef.current = { startX: e.clientX, startW: inspectorWidth };
        const onMove = (ev: MouseEvent) => {
            if (!resizeRef.current) return;
            const delta = resizeRef.current.startX - ev.clientX;
            const next = Math.min(Math.max(resizeRef.current.startW + delta, 280), 720);
            setInspectorWidth(next);
        };
        const onUp = () => {
            resizeRef.current = null;
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
    };

    const pretty = (v: unknown) => (v instanceof DeferredCell ? t('VTable.Display.LoadValue') : v == null ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
    const selected = mode === 'cell' && payload && 'value' in payload ? payload : null;
    const cell = open && selected?.value instanceof DeferredCell ? selected.value : null;
    const row = mode === 'row' && payload && 'rowData' in payload ? payload.rowData : null;
    const deferred = Object.values(row ?? {}).filter((value): value is DeferredCell => value instanceof DeferredCell);
    const loadRow = open && deferred.length > 0 && rowViewMode === 'json';
    const request = useQuery({
        queryKey: ['result-cell', cell?.url, loadRow ? deferred.map(value => value.url) : null],
        enabled: open && (!!cell || loadRow),
        queryFn: async ({ signal }) => (cell ? { value: await cell.read(signal) } : { row: await resolveRow(row!, signal) }),
        retry: false,
        gcTime: 0,
        staleTime: Infinity,
    });
    const waiting = (cell || loadRow) && !request.data;
    const cellPayload = cell && selected ? { ...selected, value: request.data?.value, context: selected.context && { ...selected.context, value: request.data?.value } } : selected;
    const rowPayload = mode === 'row' && payload && 'rowData' in payload ? { ...payload, rowData: request.data?.row ?? payload.rowData } : null;
    const rowEditorAvailable = Boolean(rowPayload && columnMetas?.length && getCellEditState && onCellChange && onRevertCell);
    const rowColumns: InspectorColumnMeta[] = columnMetas?.length ? columnMetas : Object.keys(rowPayload?.rowData ?? {}).map(name => ({ name }));
    const normalizedFilter = filter.trim().toLowerCase();
    const filteredRowColumns = rowPayload
        ? rowColumns.filter(column => {
              if (!normalizedFilter) return true;
              const value = rowPayload.rowData[column.name];
              return `${column.name} ${column.type ?? ''} ${pretty(value)}`.toLowerCase().includes(normalizedFilter);
          })
        : [];
    const resolvedPortalContainer = portalContainer === undefined ? defaultPortalContainer : portalContainer;

    if (!open || !resolvedPortalContainer) return null;

    return createPortal(
        <aside
            data-testid="cell-inspector-panel"
            className={cn('pointer-events-auto inset-y-0 right-0 z-30 flex flex-col border-l bg-card shadow-lg', position === 'fixed' ? 'fixed' : 'absolute')}
            style={{ width: inspectorWidth }}
        >
            {/* drag handle */}
            <div className="absolute left-0 top-0 h-full w-1.5 cursor-col-resize" onMouseDown={startResize} title={t('VTable.Inspector.ResizeTitle')} />

            {/* Header */}
            <header className="px-3 py-2 border-b flex items-center justify-between shrink-0">
                <div className="text-sm font-medium">
                    {mode === 'cell' && t('VTable.Inspector.TitleCell')}
                    {mode === 'row' && t('VTable.Inspector.TitleRow')}
                </div>
                <div className="flex items-center gap-2">
                    {cellPayload && !waiting && (
                        <CopyButton
                            size="sm"
                            className="text-xs px-2 py-1 h-auto"
                            text={
                                cellPayload.value instanceof Uint8Array
                                    ? () => String(rawCellValue(cellPayload.value))
                                    : typeof cellPayload.value === 'object' && cellPayload.value !== null
                                      ? JSON.stringify(cellPayload.value)
                                      : pretty(cellPayload.value)
                            }
                        />
                    )}
                    {rowPayload && !waiting && rowViewMode === 'json' && (
                        <CopyButton
                            size="sm"
                            className="text-xs px-2 py-1 h-auto"
                            text={JSON.stringify(rowPayload.rowData, null, 2)}
                            label={t('VTable.Inspector.CopyJson')}
                            copiedLabel={t('VTable.Inspector.CopiedJson')}
                        />
                    )}
                    {rowPayload && rowViewMode === 'table' && (
                        <CopyButton
                            text={async () => {
                                try {
                                    return Object.values(await resolveRow(rowPayload.rowData))
                                        .map(v => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)))
                                        .join('\t');
                                } catch {
                                    toast.error(t('VTable.Display.LoadFailed'));
                                    return null;
                                }
                            }}
                            label={t('VTable.Inspector.CopyRow')}
                            size="sm"
                            className="text-xs px-2 py-1 h-auto"
                            copiedLabel={t('VTable.Inspector.CopiedRow')}
                        />
                    )}
                    <button className="text-xs px-2 py-1 h-auto rounded border hover:bg-accent" onClick={() => setOpen(false)} title={t('VTable.Inspector.Close')}>
                        {t('VTable.Inspector.Close')}
                    </button>
                </div>
            </header>
            {editControls}

            <div className="flex-1 overflow-auto p-3 text-sm leading-6">
                {waiting && (
                    <div role="status" className="text-xs text-muted-foreground">
                        {request.isError ? (
                            <>
                                {t('VTable.Display.LoadFailed')}{' '}
                                <button className="underline" onClick={() => void request.refetch()}>
                                    {t('VTable.Display.Retry')}
                                </button>
                            </>
                        ) : (
                            t('VTable.Display.LoadingValue')
                        )}
                    </div>
                )}
                {cellPayload && !waiting && (
                    <>
                        <div className="mb-2 text-xs text-muted-foreground">{t('VTable.Inspector.RowWithColumn', { row: cellPayload.row + 1, column: cellPayload.col })}</div>
                        <CellDetail
                            key={JSON.stringify([cellPayload.row, cellPayload.col, cellPayload.context?.mode])}
                            context={cellPayload.context ?? { value: cellPayload.value, column: { name: cellPayload.col }, mode: 'auto' }}
                        />
                    </>
                )}

                {rowPayload && !waiting && (
                    <div className="space-y-2">
                        <div className="flex items-center justify-between mb-2">
                            <div className="text-xs text-muted-foreground">{t('VTable.Inspector.RowOnly', { row: rowPayload.row + 1 })}</div>
                            <button className="text-xs px-2 py-1 rounded border hover:bg-accent" onClick={() => setRowViewMode(rowViewMode === 'table' ? 'json' : 'table')}>
                                {rowViewMode === 'table' ? t('VTable.Inspector.ViewJson') : t('VTable.Inspector.ViewTable')}
                            </button>
                        </div>

                        {rowViewMode === 'table' ? (
                            <>
                                <input
                                    type="text"
                                    placeholder={t('VTable.Inspector.FilterPlaceholder')}
                                    className="w-full mb-2 px-2 py-1 border rounded text-sm"
                                    value={filter}
                                    onChange={e => setFilter(e.target.value)}
                                />

                                {rowEditorAvailable ? (
                                    <div className="grid grid-cols-1 gap-2">
                                        {filteredRowColumns.map(column => {
                                            const value = rowPayload.rowData[column.name];
                                            const editState = getCellEditState!(rowPayload.row, column.name);
                                            return (
                                                <InspectorFieldEditor
                                                    key={column.name}
                                                    rowIndex={rowPayload.row}
                                                    column={column}
                                                    value={value}
                                                    state={editState}
                                                    onChange={nextValue =>
                                                        onCellChange!({
                                                            rowIndex: rowPayload.row,
                                                            column: column.name,
                                                            originalValue: value,
                                                            nextValue,
                                                        })
                                                    }
                                                    onRevert={() => onRevertCell!(rowPayload.row, column.name)}
                                                />
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <div className="grid grid-cols-1 gap-2">
                                        {filteredRowColumns.map(column => {
                                            const value = rowPayload.rowData[column.name];
                                            return (
                                                <div key={column.name} className="border rounded p-2">
                                                    <div className="text-xs font-medium text-muted-foreground">{column.name}</div>
                                                    <div className="text-sm break-words whitespace-pre-wrap">
                                                        {value instanceof DeferredCell ? <DeferredRowField cell={value} key={value.url} /> : pretty(value)}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </>
                        ) : (
                            <pre className="whitespace-pre-wrap break-words text-xs">{JSON.stringify(rowPayload.rowData, null, 2)}</pre>
                        )}
                    </div>
                )}
            </div>

            {pendingChangesCount > 0 && onShowPendingChanges ? (
                <div className="shrink-0 border-t p-3">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="w-full justify-start gap-2 tabular-nums border-orange-500/40 text-orange-700 hover:border-orange-500/60 hover:text-orange-800 dark:text-orange-300 dark:hover:text-orange-200"
                        data-testid="inspector-review-changes"
                        onClick={onShowPendingChanges}
                    >
                        <PanelRightOpen className="size-4" aria-hidden="true" />
                        <span className="flex-1 text-left">{editorT('ReviewChanges', { count: pendingChangesCount })}</span>
                        <span className="size-2 rounded-full bg-orange-500" aria-hidden="true" />
                    </Button>
                </div>
            ) : null}
        </aside>,
        resolvedPortalContainer,
    );
}

function DeferredRowField({ cell }: { cell: DeferredCell }) {
    const [open, setOpen] = useState(false);
    const t = useTranslations('SqlConsole.VTable.Display');
    const request = useQuery({ queryKey: ['result-row-field', cell.url], enabled: open, queryFn: ({ signal }) => cell.read(signal), retry: false, gcTime: 0, staleTime: Infinity });
    const context = { column: { name: cell.info.column }, mode: 'auto' as const, value: request.data };
    if (!open) return <DeferredSummary cell={cell} context={context} open={() => setOpen(true)} />;
    if (request.isError)
        return (
            <button onClick={() => void request.refetch()}>
                {t('LoadFailed')} {t('Retry')}
            </button>
        );
    if (request.isPending) return t('LoadingValue');
    return <CellDetail context={context} />;
}
