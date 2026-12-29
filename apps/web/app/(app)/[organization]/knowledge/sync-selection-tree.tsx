'use client';

import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, Inbox } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { selectionIndex, selectionShrank, toggleSelection, type SyncEntry, type SyncRule } from '@dory/shared/utils/knowledge-sync-selection';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useConnectorError } from './use-connector-error';

type Props = {
    rootName: string;
    list: (parent: string, signal: AbortSignal) => Promise<SyncEntry[]>;
    rules: SyncRule[];
    previous?: SyncRule[];
    onChange: (rules: SyncRule[]) => void;
    disabled?: boolean;
};

export function SyncSelectionTree(props: Props) {
    const t = useTranslations('Knowledge.Connections');
    const id = useId();
    const index = useMemo(() => selectionIndex(props.rules), [props.rules]);
    const counts = { folders: 0, files: 0, excluded: 0 };
    for (const rule of props.rules) {
        if (!rule.include) counts.excluded++;
        else if (rule.kind === 'file') counts.files++;
        else counts.folders++;
    }
    return (
        <div className="min-w-0 space-y-2">
            <p className="text-xs text-muted-foreground">{t('RangeIncludes')}</p>
            <div className="max-h-[min(48dvh,24rem)] overflow-auto rounded-md border p-1" aria-label={t('SyncRange')} role="group">
                <TreeRow {...props} cacheId={id} index={index} entry={{ id: '', name: props.rootName, kind: 'folder' }} ancestors={[]} />
            </div>
            <p aria-live="polite" className="text-xs text-muted-foreground">
                {t('RangeCounts', counts)}
            </p>
            {props.previous && !counts.folders && !counts.files ? (
                <p className="text-sm">{t('RangeDisconnect')}</p>
            ) : (
                props.previous &&
                selectionShrank(props.previous, props.rules) && (
                    <p role="status" className="text-sm">
                        {t('RangeShrink')}
                    </p>
                )
            )}
        </div>
    );
}

type RowProps = Props & { cacheId: string; index: ReturnType<typeof selectionIndex>; entry: SyncEntry; ancestors: string[] };

function rowIndent(depth: number) {
    return 8 + 14 * Math.min(depth, 7);
}

function TreeRow(props: RowProps) {
    const { entry, ancestors, index } = props;
    const [expanded, setExpanded] = useState(entry.id === '');
    const groupId = useId();
    const folder = entry.kind === 'folder';
    const indeterminate = folder && index.branches.has(entry.id);
    const checked = !indeterminate && index.included(entry.id, ancestors, entry.kind);
    const toggle = () => props.onChange(toggleSelection(props.rules, entry, ancestors, !checked));
    const Icon = folder ? (expanded ? FolderOpen : Folder) : FileText;
    return (
        <div>
            <div className="flex min-w-0 items-center gap-1 rounded-sm px-2 hover:bg-muted" style={{ paddingInlineStart: rowIndent(ancestors.length) }}>
                <Checkbox aria-label={entry.name} checked={checked} indeterminate={indeterminate} onCheckedChange={toggle} disabled={props.disabled} />
                <button
                    type="button"
                    disabled={props.disabled}
                    aria-expanded={folder ? expanded : undefined}
                    aria-controls={folder && expanded ? groupId : undefined}
                    onClick={() => (folder ? setExpanded(!expanded) : toggle())}
                    onKeyDown={e => {
                        if (folder && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
                            e.preventDefault();
                            setExpanded(e.key === 'ArrowRight');
                        }
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1 py-1.5 text-start text-sm focus-visible:ring-2 focus-visible:ring-ring"
                >
                    {folder ? expanded ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" /> : <span className="w-3.5 shrink-0" />}
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate" title={entry.name}>
                        {entry.name}
                    </span>
                </button>
            </div>
            {folder && expanded && <TreeChildren {...props} groupId={groupId} />}
        </div>
    );
}

function TreeChildren(props: RowProps & { groupId: string }) {
    const { entry, ancestors, groupId } = props;
    const connectorError = useConnectorError();
    const t = useTranslations('Knowledge.Connections');
    const children = useQuery({
        queryKey: ['knowledge-sync-tree', props.cacheId, entry.id],
        queryFn: async ({ signal }) =>
            (await props.list(entry.id, signal)).slice().sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1)),
        staleTime: Infinity,
        gcTime: 60_000,
        retry: false,
    });
    return (
        <div id={groupId} role="group" aria-label={entry.name}>
            {children.isSuccess && children.data.length === 0 && (
                <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground" style={{ paddingInlineStart: rowIndent(ancestors.length + 1) }}>
                    <Inbox aria-hidden="true" className="ms-[2.875rem] size-4 shrink-0" strokeWidth={1.5} />
                    <span>{t('RangeEmpty')}</span>
                </div>
            )}
            {children.isPending && (
                <DelayedLoader className="px-4 py-2" label={t('RangeLoading')} />
            )}
            {children.isError && (
                <div className="px-4 py-2 text-sm">
                    <p role="alert" className="break-words text-destructive">
                        {connectorError(children.error)}
                    </p>
                    <Button type="button" variant="outline" size="sm" disabled={children.isFetching} onClick={() => void children.refetch()}>
                        {t('RetryDriveFolders')}
                    </Button>
                </div>
            )}
            {children.data?.map(child => (
                <TreeRow key={child.id} {...props} entry={child} ancestors={[...ancestors, entry.id]} />
            ))}
        </div>
    );
}
