'use client';

import { isChatResourceId } from '@/lib/chat-context/link-target';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ChatLink } from './work-documents/chat-link';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { FileCode2, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { AppliedKnowledge, KnowledgeCitation } from '@dory/shared/types/knowledge-citation';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DelayedLoader } from '@/components/ui/delayed-loader';

const KnowledgeHistoryDialog = dynamic(() => import('./knowledge-history-dialog').then(module => module.KnowledgeHistoryDialog));
const SourceViewer = dynamic(() => import('@/app/(app)/[organization]/knowledge/knowledge-sources-panel').then(module => module.SourceViewer));

const MarkdownViewer = dynamic(() => import('./work-documents/work-answer-markdown').then(module => module.WorkAnswerMarkdown));

const SmartCodeBlock = dynamic(() => import('@/components/@dory/ui/code-block/code-block').then(module => module.SmartCodeBlock));

export type KnowledgePreview = {
    kind: 'sources' | 'queries' | 'guide';
    knowledgeModelId: string;
    id: string;
    title: string;
    sourceVersion?: number;
    unversionedDocument?: boolean;
};

function KnowledgeTextPreview({ preview, organization, onClose, href }: { href: string; preview: KnowledgePreview; organization: string; onClose: () => void }) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    const overview = useTranslations('SqlConsole.Overview');
    const links = useTranslations('ChatLinks');
    const query = useQuery({
        queryKey: ['knowledge-citation-preview', organization, preview.knowledgeModelId, preview.kind, preview.id],
        queryFn: async ({ signal }) => {
            const options = { organizationId: organization, signal };
            const knowledgeModelId = preview.knowledgeModelId;
            if (preview.kind === 'guide') return (await executeActionClient<{ businessContextMd: string }>('knowledge.get', { knowledgeModelId }, options)).businessContextMd;
            return (await executeActionClient<{ sql: string }>('knowledge.getVerifiedQuery', { knowledgeModelId, id: preview.id }, options)).sql;
        },
        refetchOnMount: 'always',
        retry: false,
    });
    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent aria-describedby={undefined} className="sm:max-w-4xl">
                <DialogHeader>
                    <DialogTitle className="min-w-0 break-words pr-8">{preview.title}</DialogTitle>
                    <DialogDescription>{links('Current')}</DialogDescription>
                </DialogHeader>
                {query.isPending || query.isFetching ? (
                    <DelayedLoader label={t('ViewerLoading')} />
                ) : query.isError ? (
                    <div role="alert" className="flex items-center gap-3 text-sm">
                        {t('ViewerLoadFailed')}
                        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                            {t('ViewerRetry')}
                        </Button>
                    </div>
                ) : preview.kind === 'guide' ? (
                    <div className="max-h-[65dvh] overflow-auto">
                        <MarkdownViewer>{query.data}</MarkdownViewer>
                    </div>
                ) : (
                    <SmartCodeBlock value={query.data} type="sql" copyLabel={overview('CopySql')} className="min-w-0" maxHeightClassName="max-h-[65dvh]" />
                )}
                {query.isSuccess && !query.isFetching && (
                    <Button size="sm" className="justify-self-end" asChild>
                        <Link prefetch={false} href={href}>
                            {links('Knowledge')}
                        </Link>
                    </Button>
                )}
            </DialogContent>
        </Dialog>
    );
}

export function KnowledgePreviewDialog({ preview, onClose }: { preview: KnowledgePreview; onClose: () => void }) {
    const organization = useOrganizationId();
    const t = useTranslations('KnowledgeHistory');
    const { organization: slug } = useParams<{ organization: string }>();
    const target = '/' + encodeURIComponent(slug) + '/knowledge/' + encodeURIComponent(preview.knowledgeModelId);
    const asset = encodeURIComponent(preview.id);
    const href =
        target +
        (preview.kind === 'queries'
            ? '?tab=queries&query='
            : preview.kind === 'guide' || preview.unversionedDocument || preview.sourceVersion
              ? '?tab=documents&file='
              : '?tab=sources&source=') +
        asset;
    const [openCurrent, setOpenCurrent] = useState(false);
    if (preview.kind === 'sources' && preview.sourceVersion !== undefined)
        return (
            <KnowledgeHistoryDialog
                organization={organization}
                knowledgeModelId={preview.knowledgeModelId}
                sourceId={preview.id}
                revision={preview.sourceVersion}
                previewHref={version => href + '&sourceVersion=' + version}
                onClose={onClose}
            />
        );
    if (preview.unversionedDocument && !openCurrent)
        return (
            <Dialog open onOpenChange={open => !open && onClose()}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{preview.title}</DialogTitle>
                        <DialogDescription>{t('Unverified')}</DialogDescription>
                    </DialogHeader>
                    <Button variant="outline" onClick={() => setOpenCurrent(true)}>
                        {t('OpenCurrent')}
                    </Button>
                </DialogContent>
            </Dialog>
        );
    return preview.kind === 'sources' ? (
        <SourceViewer
            previewHref={href}
            organization={organization}
            knowledgeModelId={preview.knowledgeModelId}
            source={{ id: preview.id, fileName: preview.title }}
            onClose={onClose}
        />
    ) : (
        <KnowledgeTextPreview href={href} preview={preview} organization={organization} onClose={onClose} />
    );
}

function citationId(value: string) {
    try {
        const id = decodeURIComponent(value);
        return isChatResourceId(id) ? id : undefined;
    } catch {
        return undefined;
    }
}

export function KnowledgeCitations({ citations }: { citations?: KnowledgeCitation[] }) {
    const [preview, setPreview] = useState<(KnowledgePreview & { trigger: HTMLButtonElement }) | null>(null);
    if (!citations?.length) return null;

    function closePreview() {
        setPreview(null);
        requestAnimationFrame(() => preview?.trigger.focus({ preventScroll: true }));
    }

    return (
        <>
            <ul className="flex min-w-0 flex-wrap gap-1.5">
                {citations.map((source, index) => {
                    const asset = /^dory:\/\/knowledge\/([^/]+)\/(sources|queries)\/([^/]+)$/.exec(source.ref);
                    const kind = asset?.[2];
                    const model = asset && citationId(asset[1]);
                    const id = asset && citationId(asset[3]);
                    const duplicate = citations.some((other, n) => n !== index && other.title === source.title);
                    const label = duplicate ? `${source.title} (${citations.slice(0, index + 1).filter(other => other.title === source.title).length})` : source.title;
                    const title = `${label} · ${source.revision.slice(0, 12)}`;
                    return (
                        <li className="min-w-0 max-w-full" key={source.ref + ':' + (source.sourceVersion ?? source.revision)}>
                            {model && id && (kind === 'sources' || kind === 'queries') ? (
                                <Button
                                    type="button"
                                    size="xs"
                                    variant="secondary"
                                    className="max-w-full"
                                    title={title}
                                    aria-haspopup="dialog"
                                    onClick={event =>
                                        setPreview({
                                            kind,
                                            knowledgeModelId: model,
                                            id,
                                            title: source.title,
                                            sourceVersion: source.sourceVersion,
                                            unversionedDocument: !source.sourceVersion && /[?&]tab=documents(?:&|$)/.test(source.deepLink),
                                            trigger: event.currentTarget,
                                        })
                                    }
                                >
                                    {kind === 'sources' ? <FileText aria-hidden="true" /> : <FileCode2 aria-hidden="true" />}
                                    <span className="truncate">{label}</span>
                                    {source.sourceVersion && <span>v{source.sourceVersion}</span>}
                                </Button>
                            ) : (
                                <Button size="xs" variant="secondary" className="max-w-full" asChild>
                                    <ChatLink href={source.deepLink} title={title}>
                                        <FileCode2 aria-hidden="true" />
                                        <span className="truncate">{label}</span>
                                    </ChatLink>
                                </Button>
                            )}
                        </li>
                    );
                })}
            </ul>
            {preview && <KnowledgePreviewDialog preview={preview} onClose={closePreview} />}
        </>
    );
}

const EditWorkQuery = dynamic(() => import('./work-documents/sql-handoff').then(module => module.EditWorkQuery));

export function AppliedKnowledgeList({ citations, showQuery = false }: { citations?: AppliedKnowledge[]; showQuery?: boolean }) {
    const t = useTranslations('KnowledgeHistory');
    if (!citations?.length) return null;
    return (
        <section aria-label={t('Applied')} className="my-2 space-y-1.5 text-xs" data-testid="applied-knowledge">
            <h4 className="font-medium text-muted-foreground">{t('Applied')}</h4>
            {citations.map(item => (
                <div key={[item.resultSetId, item.ref, item.sourceVersion].join(':')} className="flex min-w-0 flex-wrap items-center gap-2">
                    <KnowledgeCitations citations={[item]} />
                    <span className="min-w-0 break-words">{item.reason}</span>
                    {showQuery && (
                        <EditWorkQuery workId={item.workId} sessionId={item.sessionId} open resultSetId={item.resultSetId} label={t('Correct', { number: item.setIndex + 1 })} />
                    )}
                </div>
            ))}
        </section>
    );
}
