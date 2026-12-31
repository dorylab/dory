'use client';

import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';

import { DEFAULT_EXPLORER_CATALOG } from '@/lib/explorer/types';
import type { ExplorerResource } from '@/lib/explorer/types';
import { knowledgeTarget } from '@/lib/knowledge-target';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { DriverTableBrowser } from '@/app/(app)/[organization]/components/table-browser/driver-table-browser';

import { useTable } from '../hooks/use-table';

type TableResourceViewProps = {
    catalog: string;
    resource: Extract<ExplorerResource, { kind: 'object' }>;
};

export function TableResourceView({ resource, catalog }: TableResourceViewProps) {
    const { connectionId, driver, database, tableName } = useTable(resource);

    // The explorer can remount when the source metadata arrives. Keep the selected
    // subtab alongside the knowledge base so that a late response cannot reset it.
    const [{ knowledgeBase, tab }, setSelection] = useQueryStates({
        knowledgeBase: parseAsString,
        tab: parseAsStringLiteral(['overview', 'data', 'structure', 'stats', 'indexes', 'knowledge'] as const),
    });
    if (!connectionId) return <DelayedLoader />;
    const engine = driver.table.getTableBrowserDriver();
    const target = knowledgeTarget(
        {
            connectionId,
            database,
            table: resource.name,
            schema: resource.schema,
            ...(catalog && catalog !== DEFAULT_EXPLORER_CATALOG && { catalog }),
            ...(resource.objectKind === 'view' && { objectType: 'view' as const }),
        },
        engine ?? '',
    );
    return (
        <DriverTableBrowser
            key={JSON.stringify(target)}
            driver={engine}
            knowledgeObject={target}
            activeSubTab={knowledgeBase ? 'knowledge' : (tab ?? 'data')}
            onSubTabChange={next => void setSelection({ tab: next === 'data' ? null : next, knowledgeBase: next === 'knowledge' ? knowledgeBase : null })}
            connectionId={connectionId}
            databaseName={database}
            tableName={tableName}
            inspectorPortalMode="viewport"
        />
    );
}
