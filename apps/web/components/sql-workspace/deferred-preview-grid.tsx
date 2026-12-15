'use client';

import dynamic from 'next/dynamic';
import { useMemo } from 'react';

const VTable = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/components/result-table/vtable'), { ssr: false });
const noop = () => undefined;

export function DeferredPreviewGrid({ rows, columns }: { rows: Record<string, unknown>[]; columns: string[] }) {
    const results = useMemo(() => rows.map(rowData => ({ rowData })), [rows]);
    const columnMetas = useMemo(() => columns.map(name => ({ name })), [columns]);
    return (
        <div className="relative h-60 min-w-0">
            <VTable results={results} columnMetas={columnMetas} onStatsChange={noop} showFiltersBar={false} />
        </div>
    );
}
