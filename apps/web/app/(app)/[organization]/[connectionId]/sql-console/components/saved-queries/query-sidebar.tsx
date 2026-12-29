'use client';

import { MemoryButton } from '@/components/knowledge/memory-dialog';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { HoverCardContent } from '@/registry/new-york-v4/ui/hover-card';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import type { SavedQueriesView } from '../../sql-console.store';

type QuerySidebarProps = {
    connectionId?: string | null;
    sourceName?: string;
    snapshotSessionId?: string;
    view: SavedQueriesView;
    onChange: (view: SavedQueriesView) => void;
    includeKnowledge?: boolean;
    children: ReactNode;
};

export function QuerySidebar({ connectionId, sourceName, snapshotSessionId, view, onChange, includeKnowledge, children }: QuerySidebarProps) {
    const t = useTranslations('SqlConsole.SavedQueries');
    return (
        <div className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-col gap-2 overflow-hidden px-2 pb-3 pt-1">
            <div className="w-full min-w-0 max-w-full px-1">
                <Select value={view} onValueChange={value => value !== null && onChange(value as SavedQueriesView)}>
                    <SelectTrigger size="sm" className="w-full min-w-0 max-w-full justify-between bg-background">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start" className="w-[var(--anchor-width)]">
                        <SelectItem value="my-queries">{t('MyQueries')}</SelectItem>
                        {includeKnowledge && <SelectItem value="knowledge-queries">{t('KnowledgeQueries')}</SelectItem>}
                        <SelectItem value="query-history">{t('QueryHistory')}</SelectItem>
                    </SelectContent>
                </Select>
            </div>
            {children}
            {connectionId && <MemoryButton sources={[{ connectionId, name: sourceName ?? connectionId }]} snapshotSessionId={snapshotSessionId} />}
        </div>
    );
}

export function QuerySearch({ value, onChange, history }: { value: string; onChange: (value: string) => void; history?: boolean }) {
    const t = useTranslations();
    const placeholder = history ? t('DoryUI.Select.SearchPlaceholder') : t('SqlConsole.SavedQueries.SearchPlaceholder');
    return <Input value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} className="h-8 min-w-0 flex-1" />;
}

export function summarizeSql(sqlText: string) {
    return sqlText.replace(/\s+/g, ' ').trim();
}

export function QuerySummary({ title, sql, onSelect }: { title: string; sql: string; onSelect: () => void }) {
    return (
        <button type="button" className="flex-1 min-w-0 text-left" onClick={onSelect}>
            <div className="text-sm font-medium truncate max-w-full">{title}</div>
            <div className="text-[11px] text-muted-foreground truncate max-w-full">{summarizeSql(sql) || '—'}</div>
        </button>
    );
}

export function QueryPreview({ title, subtitle, sql, children }: { title: string; subtitle?: string; sql: string; children?: ReactNode }) {
    return (
        <HoverCardContent side="right" align="start" sideOffset={12} className="w-[420px] p-0 z-40">
            <div className="space-y-4 p-4">
                <div className="space-y-1">
                    <div className="break-words text-lg font-semibold text-foreground">{title}</div>
                    {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
                </div>
                {children}
                <SmartCodeBlock value={sql || ' '} type="sql" maxHeightClassName="max-h-64" />
            </div>
        </HoverCardContent>
    );
}
