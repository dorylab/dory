'use client';

import type { ComponentProps, ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { Group, Panel, Separator } from 'react-resizable-panels';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { useTranslations } from 'next-intl';
import { SQL_EDITOR_QUERY_LIMIT_OPTIONS, SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE } from '@/shared/stores/sql-editor-settings.store';
import { Check, ChevronDown, Save, Play, ShieldAlert, Square } from 'lucide-react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import { DelayedLoader } from '@/components/ui/delayed-loader';

const SQLEditor = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/components/sql-editor'), { ssr: false });

export function SqlRunOptions({
    disabled,
    onRun,
    runLabel,
    queryLimit,
    onLimitChange,
    maxRows,
}: {
    disabled: boolean;
    onRun: () => void;
    runLabel: string;
    queryLimit: number | null;
    onLimitChange: (value: string) => void;
    maxRows?: number;
}) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="default" className="rounded-l-none px-2 cursor-pointer" aria-label="Run options" />}>
                <ChevronDown className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                <DropdownMenuItem disabled={disabled} onClick={onRun}>
                    <Play className="h-4 w-4" />
                    {runLabel}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={queryLimit === null ? SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE : String(queryLimit)} onValueChange={onLimitChange}>
                    {maxRows === undefined && <DropdownMenuRadioItem value={SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE}>No limit</DropdownMenuRadioItem>}
                    {SQL_EDITOR_QUERY_LIMIT_OPTIONS.filter(option => maxRows === undefined || option <= maxRows).map(option => (
                        <DropdownMenuRadioItem key={option} value={String(option)}>
                            Limit {option}
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

export function SqlSaveAction({ saved, disabled, onSave }: { saved: boolean; disabled: boolean; onSave: () => void }) {
    const t = useTranslations('SqlConsole');
    return saved ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Check className="h-4 w-4" />
            {t('Toolbar.Saved')}
        </div>
    ) : (
        <Button variant="outline" size="sm" className="gap-2" onClick={onSave} disabled={disabled}>
            <Save className="h-4 w-4" />
            {t('Toolbar.SaveQuery')}
        </Button>
    );
}

export function SqlQueryToolbar({
    runLabel,
    running,
    disabled,
    onRun,
    onCancel,
    cancelLabel,
    runOptions,
    primaryActions,
    actions,
    replacement,
    productionGuard,
}: {
    runLabel: string;
    running: boolean;
    disabled?: boolean;
    onRun: () => void;
    onCancel?: () => void;
    cancelLabel: string;
    runOptions?: ReactNode;
    primaryActions?: ReactNode;
    actions?: ReactNode;
    replacement?: ReactNode;
    productionGuard?: boolean;
}) {
    const t = useTranslations('SqlConsole');
    return (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2" data-testid="sql-query-toolbar">
            {productionGuard && (
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <Badge
                                variant="outline"
                                className="shrink-0 cursor-help gap-1 border-red-500/30 bg-red-500/10 px-1.5 text-[10px] font-medium text-red-700 dark:text-red-300"
                                data-testid="production-guard-badge"
                            />
                        }
                    >
                        <ShieldAlert className="size-3" aria-hidden="true" />
                        {t('Toolbar.ProductionGuard')}
                    </TooltipTrigger>
                    <TooltipContent>
                        <p>{t('Toolbar.ProductionGuardTooltip')}</p>
                    </TooltipContent>
                </Tooltip>
            )}
            {replacement ?? (
                <>
                    <div className="flex items-center">
                        <Button
                            disabled={running || disabled}
                            size="sm"
                            className={`cursor-pointer gap-2 ${runOptions ? 'rounded-r-none' : ''}`}
                            onClick={onRun}
                            data-testid="run-query"
                        >
                            {running ? <DelayedLoader variant="inline" className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                            {runLabel}
                        </Button>
                        {runOptions}
                    </div>
                    {primaryActions}
                </>
            )}
            {running && onCancel && (
                <Button variant="outline" size="sm" className="gap-2" onClick={onCancel}>
                    <Square className="h-4 w-4" />
                    {cancelLabel}
                </Button>
            )}
            <div className="flex-1" />
            {actions}
        </div>
    );
}

export function SqlQueryPane({
    toolbar,
    editor,
    results,
    layout,
}: {
    toolbar: ReactNode;
    editor: ComponentProps<typeof SQLEditor>;
    results: ReactNode;
    layout?: Pick<ComponentProps<typeof Group>, 'groupRef' | 'defaultLayout' | 'onLayoutChanged'>;
}) {
    return (
        <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="sql-query-pane">
            {toolbar}
            <Group orientation="vertical" className="min-h-0 flex-1" defaultLayout={{ 'editor-panel': 20, 'result-panel': 80 }} {...layout}>
                <Panel id="editor-panel" minSize="15%" className="min-h-0">
                    <div className="flex h-full min-h-0 flex-col border-b">
                        <SQLEditor {...editor} />
                    </div>
                </Panel>
                <Separator className="h-1.5 bg-border transition-colors" />
                <Panel id="result-panel" minSize="20%" className="min-h-0">
                    <div className="relative flex h-full min-h-0 flex-col">{results}</div>
                </Panel>
            </Group>
        </div>
    );
}
