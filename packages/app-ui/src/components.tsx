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

export function Button({ variant = 'primary', className = '', ...props }: ComponentProps<'button'> & { variant?: 'primary' | 'outline' }) {
    return <button type="button" className={`dory-button ${className}`} data-variant={variant} {...props} />;
}

export function Input({ className = '', ...props }: ComponentProps<'input'>) {
    return <input className={`dory-input ${className}`} {...props} />;
}

export function Select({ className = '', ...props }: ComponentProps<'select'>) {
    return <select className={`dory-input ${className}`} {...props} />;
}

export function Loading({ children }: { children?: ReactNode }) {
    const text = useUiMessages();
    return (
        <div className="dory-status" role="status">
            {children ?? text.loading}
        </div>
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
    loading,
    error,
    empty,
    retry,
}: {
    rows: RecordRow[];
    columns?: DataColumn[];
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
            <table>
                <thead>
                    <tr>
                        {columns.map(c => (
                            <th scope="col" key={c.key}>
                                {c.title ?? c.key}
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
                                    <td key={c.key} title={text}>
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
