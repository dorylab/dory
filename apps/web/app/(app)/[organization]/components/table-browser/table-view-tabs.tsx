'use client';

import { useMemo, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import type { SQLTab } from '@dory/shared/types/tabs';
import { useTranslations } from 'next-intl';

import { useSqlSource } from '@/components/app-workspace/sql-source';
import { confirmObjectLeave } from '@/components/knowledge/object-documentation';
import TableDataPreview from './components/data-preview';
import { TableKnowledge } from './components/knowledge';
import { TableOverview } from './components/overview';
import TableStats from './components/stats';
import TableStructure from './components/structure';

import type { TableSubTab } from './types';
import { supportsTableStats } from './utils';

type TableViewTabsProps = {
    activeTab?: SQLTab;
    connectionId?: string;
    databaseName?: string;
    tableName?: string;
    driver?: string;
    knowledgeObject?: KnowledgeTarget;
    inspectorPortalMode?: 'preview' | 'viewport';
    activeSubTab?: TableSubTab;
    initialSubTab?: TableSubTab;
    onSubTabChange?: (tab: TableSubTab) => void;
};

export function TableViewTabs({
    activeTab,
    connectionId,
    databaseName,
    tableName,
    driver,
    knowledgeObject,
    inspectorPortalMode,
    activeSubTab,
    initialSubTab = 'overview',
    onSubTabChange,
}: TableViewTabsProps) {
    const t = useTranslations('TableBrowser');
    const source = useSqlSource();
    const subTabs = useMemo<TableSubTab[]>(
        () =>
            source?.snapshot
                ? ['data', 'structure']
                : source
                  ? ['data', 'structure', 'knowledge']
                  : supportsTableStats(driver)
                    ? ['overview', 'data', 'structure', 'stats', 'knowledge']
                    : ['overview', 'data', 'structure', 'knowledge'],
        [driver, source],
    );
    const contentKey = useMemo(() => `${databaseName ?? ''}:${tableName ?? ''}`, [databaseName, tableName]);
    const [localTabState, setLocalTabState] = useState<{ key: string; tab: TableSubTab }>(() => ({
        key: contentKey,
        tab: initialSubTab,
    }));
    const [paginationPortalContainer, setPaginationPortalContainer] = useState<HTMLElement | null>(null);
    const localTab = localTabState.key === contentKey ? localTabState.tab : initialSubTab;
    const currentTab = source && !subTabs.includes(activeSubTab ?? localTab) ? 'data' : (activeSubTab ?? localTab);

    const handleTabChange = (value: string) => {
        if (currentTab === 'knowledge' && value !== 'knowledge' && !confirmObjectLeave()) return;
        const next = (subTabs.find(tab => tab === value) ?? 'data') as TableSubTab;
        setLocalTabState({ key: contentKey, tab: next });
        onSubTabChange?.(next);
    };

    return (
        <Tabs value={currentTab} onValueChange={handleTabChange} className="flex h-full flex-col gap-0" key={contentKey}>
            <div className="flex-1 min-h-0">
                <TabsContent value="overview" className="h-full">
                    <TableOverview databaseName={databaseName} tableName={tableName} />
                </TabsContent>
                <TabsContent value="data" className="h-full">
                    <TableDataPreview
                        activeTab={activeTab}
                        connectionId={connectionId}
                        databaseName={databaseName}
                        tableName={tableName}
                        inspectorPortalMode={inspectorPortalMode}
                        paginationPortalContainer={paginationPortalContainer}
                        driver={driver}
                    />
                </TabsContent>
                <TabsContent value="knowledge" className="h-full mt-0">
                    <TableKnowledge
                        knowledgeObject={knowledgeObject}
                        connectionId={source?.connectionId ?? activeTab?.connectionId ?? connectionId}
                        databaseName={databaseName}
                        tableName={tableName}
                        driver={driver}
                    />
                </TabsContent>
                <TabsContent value="structure" className="h-full">
                    <TableStructure databaseName={databaseName} tableName={tableName} />
                </TabsContent>
                {supportsTableStats(driver) ? (
                    <TabsContent value="stats" className="h-full">
                        <TableStats databaseName={databaseName} tableName={tableName} driver={driver} />
                    </TabsContent>
                ) : null}
            </div>

            <div className="no-scrollbar flex h-7 shrink-0 items-center gap-4 overflow-x-auto overflow-y-hidden border-t bg-card" data-testid="table-subtabs-footer">
                <TabsList className="h-7 shrink-0 justify-start p-0.5">
                    {subTabs.map(tab => (
                        <TabsTrigger key={tab} value={tab} className="h-6 cursor-pointer px-3 py-0 text-xs after:hidden">
                            {t(`Tabs.${tab}`)}
                        </TabsTrigger>
                    ))}
                </TabsList>
                <div ref={setPaginationPortalContainer} className="flex min-w-max flex-1 items-center justify-end" />
            </div>
        </Tabs>
    );
}
