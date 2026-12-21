'use client';

import { ChatText } from './work-documents/chat-link';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { newEntityId } from '@dory/shared/id';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { executeActionClient } from '@/lib/actions/client';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/registry/new-york-v4/ui/dialog';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { SqlDiff } from '@/components/work-documents/sql-diff';

type Edition = {
    revision: number;
    fileName: string;
    origin: 'baseline' | 'created' | 'manual' | 'generated' | 'renamed' | 'proposal' | 'restore';
    createdAt: string;
    restoredFrom: number | null;
    createdBy: string | null;
    reason: string | null;
    connectionName: string | null;
};
type Details = Edition & {
    contentText: string;
    sqlExample: { sql: string; database?: string | null; dialect?: string | null; snapshotSources?: { table: string; version: number }[] } | null;
};
type HistoryResult = { current: number; canRestore: boolean; versions: (Edition & { hasSql: boolean })[] };
type HistoryProps = {
    previewHref?: (version: number) => string;
    organization: string;
    knowledgeModelId: string;
    sourceId: string;
    revision?: number;
    onClose: () => void;
    onRestored?: () => void;
};

export function KnowledgeHistoryDialog({ previewHref, organization, knowledgeModelId, sourceId, revision, onClose, onRestored }: HistoryProps) {
    const t = useTranslations('KnowledgeHistory');
    const links = useTranslations('ChatLinks');
    const format = useFormatter();
    const client = useQueryClient();
    const [selected, setSelected] = useState(revision);
    const [review, setReview] = useState<{ expectedRevision: number; revision: number; requestId: string } | null>(null);
    const scope = { knowledgeModelId, sourceId };
    const queryKey = ['knowledge-history', organization, knowledgeModelId, sourceId];
    const options = { retry: false, refetchOnMount: 'always', gcTime: 0 } as const;
    const history = useQuery({
        ...options,
        queryKey,
        queryFn: ({ signal }) => executeActionClient<HistoryResult>('knowledge.listVersions', scope, { organizationId: organization, signal }),
    });
    const versionNumber = selected ?? history.data?.current;
    const getEdition = (value: number | undefined) => ({
        ...options,
        queryKey: [...queryKey, value],
        enabled: Boolean(value && history.isSuccess && history.data.versions.some(row => row.revision === value)),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
            executeActionClient<Details>('knowledge.getVersion', { ...scope, revision: value }, { organizationId: organization, signal }),
    });
    const version = useQuery(getEdition(versionNumber));
    const current = useQuery(getEdition(review?.expectedRevision));
    const restore = useMutation({
        mutationFn: (input: NonNullable<typeof review>) =>
            executeActionClient<{ revision: number }>('knowledge.restoreVersion', { ...scope, ...input }, { organizationId: organization }),
        onSuccess: result => {
            void client.invalidateQueries({ queryKey: ['knowledge-model', knowledgeModelId] });
            void client.invalidateQueries({ queryKey: ['knowledge-directory-search'] });
            void client.invalidateQueries({ queryKey: ['knowledge-citation-preview', organization, knowledgeModelId] });
            void client.invalidateQueries({ queryKey: ['knowledge-history', organization, knowledgeModelId, sourceId] });
            toast.success(t('Restored', { version: result.revision }));
            onRestored?.();
            onClose();
        },
        onError: () => {
            void history.refetch();
        },
    });
    const target = version.data;
    const latest = current.data;
    const changed = review && review.expectedRevision !== history.data?.current;
    const loading = history.isFetching || version.isFetching || Boolean(review && current.isFetching);
    const unavailable =
        !history.isSuccess || !version.isSuccess || !target || target.revision !== versionNumber || !history.data.versions.some(v => v.revision === target.revision);
    const showDiff = review && latest && current.isSuccess && !changed;
    return (
        <Dialog
            open
            onOpenChange={value => {
                if (!value && !restore.isPending) onClose();
            }}
        >
            <DialogContent className="flex h-[min(44rem,90dvh)] min-w-0 flex-col gap-3 overflow-hidden sm:max-w-4xl">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <History className="size-4" />
                        {t('Title')}
                    </DialogTitle>
                    <DialogDescription>{previewHref ? links('ReadOnly') : t('Description')}</DialogDescription>
                </DialogHeader>
                <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:grid-rows-1">
                    <nav aria-label={t('Title')} className="flex gap-1 overflow-auto sm:flex-col sm:border-e sm:pe-3">
                        {history.isSuccess &&
                            !history.isFetching &&
                            history.data.versions.map(row => (
                                <button
                                    key={row.revision}
                                    type="button"
                                    disabled={restore.isPending}
                                    aria-current={row.revision === versionNumber ? 'true' : undefined}
                                    className="shrink-0 rounded-md px-3 py-2 text-start text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-muted"
                                    onClick={() => {
                                        setSelected(row.revision);
                                        setReview(null);
                                        restore.reset();
                                    }}
                                >
                                    <span className="flex items-center gap-2 text-sm font-medium">
                                        v{row.revision} {row.revision === history.data.current && <span className="text-xs text-primary">{t('Current')}</span>}
                                    </span>
                                    <span className="block">
                                        {t(row.origin)}
                                        {row.restoredFrom ? ` · v${row.restoredFrom}` : ''}
                                        {row.hasSql ? ' · SQL' : ''}
                                    </span>
                                    <span className="text-muted-foreground">{format.dateTime(new Date(row.createdAt), { dateStyle: 'short', timeStyle: 'short' })}</span>
                                </button>
                            ))}
                    </nav>
                    <div className="min-h-0 min-w-0 space-y-3 overflow-y-auto pe-2 text-sm" data-testid="knowledge-history-detail">
                        {loading ? (
                            <DelayedLoader label={t('Loading')} />
                        ) : unavailable ? (
                            <p role="alert">{t('Unavailable')}</p>
                        ) : (
                            <>
                                <h3 className="break-words font-medium">
                                    {target.fileName} · v{target.revision}
                                </h3>
                                <div className="space-y-1 break-words text-xs text-muted-foreground">
                                    <p>
                                        {target.connectionName ?? t('AllSources')}
                                        {target.createdBy ? ' · ' + t('Author', { author: target.createdBy }) : ''}
                                    </p>
                                    {target.reason && <p>{target.reason}</p>}
                                </div>
                                {review ? (
                                    showDiff ? (
                                        <>
                                            <h4 className="font-medium">{t('Changes', { from: review.expectedRevision, to: review.revision })}</h4>
                                            <SqlDiff before={versionText(latest, t('AllSources'), t('NoSql'))} after={versionText(target, t('AllSources'), t('NoSql'))} />
                                            <p>{t('ConfirmBody')}</p>
                                        </>
                                    ) : (
                                        <p role="alert">{changed ? t('Changed') : t('Unavailable')}</p>
                                    )
                                ) : (
                                    <>
                                        <pre className="whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 text-sm">
                                            {previewHref ? <ChatText text={target.contentText} /> : target.contentText}
                                        </pre>
                                        {target.sqlExample ? (
                                            <div className="min-w-0 space-y-2">
                                                <h4 className="font-medium">{t('Sql')}</h4>
                                                <p className="break-words text-xs text-muted-foreground">
                                                    {[
                                                        target.sqlExample.database,
                                                        target.sqlExample.dialect,
                                                        ...(target.sqlExample.snapshotSources ?? []).map(s => s.table + ' v' + s.version),
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </p>
                                                <SmartCodeBlock value={target.sqlExample.sql} type="sql" copyLabel={t('Copy')} maxHeightClassName="max-h-64" />
                                            </div>
                                        ) : (
                                            <p className="text-muted-foreground">{t('NoSql')}</p>
                                        )}
                                    </>
                                )}
                                {restore.isError && !changed && (
                                    <p role="alert" className="text-destructive">
                                        {t('Failed')}
                                    </p>
                                )}
                            </>
                        )}
                    </div>
                </div>
                <div className="flex justify-end gap-2 border-t pt-3">
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={restore.isPending}
                        onClick={() => {
                            if (review) {
                                setReview(null);
                                restore.reset();
                            } else onClose();
                        }}
                    >
                        {review ? t('Back') : t('Close')}
                    </Button>
                    {previewHref && !loading && !unavailable && (
                        <Button size="sm" asChild>
                            <Link href={previewHref(target.revision)} prefetch={false}>
                                {links('KnowledgeVersion', { version: target.revision })}
                            </Link>
                        </Button>
                    )}
                    {!previewHref &&
                        !loading &&
                        !unavailable &&
                        history.data.canRestore &&
                        target.revision !== history.data.current &&
                        (review ? (
                            <Button size="sm" disabled={!showDiff || restore.isPending} onClick={() => restore.mutate(review)}>
                                {t('Confirm')}
                            </Button>
                        ) : (
                            <Button size="sm" onClick={() => setReview({ revision: target.revision, expectedRevision: history.data.current, requestId: newEntityId() })}>
                                {t('Restore')}
                            </Button>
                        ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}

function versionText(details: Details, all: string, none: string) {
    const example = details.sqlExample;
    return [
        details.fileName,
        details.connectionName ?? all,
        details.contentText,
        example ? [example.database, example.dialect, ...(example.snapshotSources ?? []).map(s => s.table + ' v' + s.version), example.sql].filter(Boolean).join('\n') : none,
    ].join('\n\n');
}
