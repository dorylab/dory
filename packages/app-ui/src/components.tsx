import { Button, Loading } from './controls.js';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { useAppLocale, useUiMessages } from './i18n.js';

export function AppPage({ title, children, actions }: { title: ReactNode; children: ReactNode; actions?: ReactNode }) {
    return (
        <main className="dory-page">
            <header>
                <h1>{title}</h1>
                {actions}
            </header>
            {children}
        </main>
    );
}

export function Toolbar({ children }: { children: ReactNode }) {
    return <div className="dory-toolbar">{children}</div>;
}

export function NavigationItem({ className = '', ...props }: ComponentProps<'button'>) {
    return <Button variant="ghost" size="sm" className={`dory-nav-item ${className}`} {...props} />;
}

export function Pagination({
    page,
    pageSize,
    total,
    onPageChange,
    previousLabel,
    nextLabel,
    children,
}: {
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (page: number) => void;
    previousLabel: string;
    nextLabel: string;
    children?: ReactNode;
}) {
    const locale = useAppLocale();
    const first = page * pageSize;
    const last = Math.min(total, first + pageSize);
    const number = (value: number) => value.toLocaleString(locale);
    return (
        <footer className="dory-pagination">
            {children}
            <span aria-live="polite">
                {number(total ? first + 1 : 0)}–{number(last)} / {number(total)}
            </span>
            <Button size="icon" variant="outline" aria-label={previousLabel} disabled={page <= 0} onClick={() => onPageChange(page - 1)}>
                <ChevronLeft size={16} />
            </Button>
            <Button size="icon" variant="outline" aria-label={nextLabel} disabled={last >= total} onClick={() => onPageChange(page + 1)}>
                <ChevronRight size={16} />
            </Button>
        </footer>
    );
}

export function EmptyState({ children }: { children?: ReactNode }) {
    const text = useUiMessages();
    return <div className="dory-status">{children ?? text.empty}</div>;
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
    const text = useUiMessages();
    return (
        <div className="dory-status" role="alert">
            <span>
                {text.failed} {error instanceof Error ? error.message : String(error)}
            </span>
            {retry && (
                <Button variant="outline" onClick={retry}>
                    {text.retry}
                </Button>
            )}
        </div>
    );
}

type RecordRow = Record<string, unknown>;
export type DataColumn = {
    key: string;
    title?: string;
    render?: (value: unknown, row: RecordRow) => ReactNode;
};

function display(value: unknown, locale: string, bytes: string): string {
    if (value == null) return '—';
    if (typeof value !== 'object') return String(value);
    if (ArrayBuffer.isView(value)) return `[${value.byteLength.toLocaleString(locale)} ${bytes}]`;
    return JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? String(item) : item));
}

export function DataTable({
    rows,
    columns = Object.keys(rows[0] ?? {}).map(key => ({ key })),
    label,
    sort,
    onSort,
    loading,
    error,
    empty,
    retry,
}: {
    rows: RecordRow[];
    columns?: DataColumn[];
    label?: string;
    sort?: { key: string; desc: boolean };
    onSort?: (sort: { key: string; desc: boolean }) => void;
    loading?: boolean;
    error?: unknown;
    empty?: ReactNode;
    retry?: () => void;
}) {
    const locale = useAppLocale();
    const { bytes } = useUiMessages();
    if (error) return <ErrorState error={error} retry={retry} />;
    if (!rows.length) return loading ? <Loading /> : <EmptyState>{empty}</EmptyState>;
    return (
        <div className="dory-table" aria-busy={loading}>
            <table aria-label={label}>
                <thead>
                    <tr>
                        {columns.map(c => (
                            <th scope="col" key={c.key} aria-sort={!onSort ? undefined : c.key !== sort?.key ? 'none' : sort.desc ? 'descending' : 'ascending'}>
                                {onSort ? (
                                    <Button variant="ghost" size="plain" onClick={() => onSort({ key: c.key, desc: sort?.key === c.key && !sort.desc })}>
                                        {c.title ?? c.key}
                                        {sort?.key !== c.key ? <ArrowUpDown size={14} /> : sort.desc ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
                                    </Button>
                                ) : (
                                    (c.title ?? c.key)
                                )}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, index) => (
                        <tr key={index}>
                            {columns.map(c => {
                                const text = display(row[c.key], locale, bytes);
                                return (
                                    <td key={c.key} data-field={c.key} title={text}>
                                        {c.render ? c.render(row[c.key], row) : text}
                                    </td>
                                );
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
