'use client';

import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { useQuery } from '@tanstack/react-query';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { ArrowUpRight, ExternalLink, Globe } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { ChatReportContext } from './chat-link';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { WebPreview, WebPreviewBody, WebPreviewNavigation } from '@/components/ai-elements/web-preview';
import { KnowledgePreviewDialog } from '@/components/knowledge-citations';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { getAgentRunSummary, type AgentRunWorkLike } from '@/lib/agent-runs/summary';
import { buildAgentRunDetailPath } from '@/lib/agent-runs/workspace-url';
import type { ChatTarget, ReportReference } from '@/lib/chat-context/link-target';
import { workRequest } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { AgentArtifactPreview } from './agent-resource-preview';
import { WorkAnswerMarkdown } from './work-answer-markdown';

type Props = { target: ChatTarget; title: string; onClose: () => void; onOpenReport?: (id: string, revision?: number) => void };
const fresh = { retry: false, gcTime: 0, refetchOnMount: 'always' } as const;

function Unavailable({ retry }: { retry?: () => void }) {
    const t = useTranslations('ChatLinks');
    return (
        <div className="space-y-3 text-sm text-muted-foreground" role="alert">
            <p>{t('Unavailable')}</p>
            {retry && (
                <Button size="sm" variant="outline" onClick={retry}>
                    {t('Retry')}
                </Button>
            )}
        </div>
    );
}

function OpenPage({ href, label }: { href: string; label: string }) {
    return (
        <Button asChild size="sm" variant="outline">
            <Link href={href} prefetch={false}>
                {label}
                <ArrowUpRight />
            </Link>
        </Button>
    );
}

function ReportPreview({ report, onOpenReport, onClose }: { report: ReportReference } & Pick<Props, 'onOpenReport' | 'onClose'>) {
    const t = useTranslations('ChatLinks');
    const org = useOrganizationId();
    const { organization } = useParams<{ organization: string }>();
    const { id, revision, group } = report;
    const query = useQuery({
        ...fresh,
        queryKey: ['chat-report-preview', org, id, revision],
        queryFn: ({ signal }) =>
            workRequest<{ document: WorkDocumentView }>('/api/work-documents/' + encodeURIComponent(id) + (revision ? '?revision=' + revision : ''), undefined, signal),
    });
    if (query.isFetching || query.isPending) return <DelayedLoader label={t('Loading')} />;
    const doc = query.data?.document;
    if (query.isError || !doc || doc.id !== id || (revision !== undefined && doc.revision !== revision)) return <Unavailable retry={() => void query.refetch()} />;
    const refs = group ? doc.content.evidenceGroups?.find(item => item.id === group)?.references : undefined;
    if (group && !refs) return <Unavailable />;
    const evidence = (doc.content.evidence ?? []).filter(item => !refs || refs.some(ref => ref.artifactId === item.artifactId));
    const href = '/' + encodeURIComponent(organization) + '/reports/' + encodeURIComponent(id) + '?revision=' + doc.revision;
    return (
        <>
            <h3 className="break-words font-semibold">
                {doc.title} · v{doc.version ?? doc.revision}
            </h3>
            {!revision && <p className="text-xs text-muted-foreground">{t('Current')}</p>}
            <div className="min-h-0 space-y-4 overflow-auto text-sm">
                {!group && (
                    <ChatReportContext.Provider value={{ id, revision: doc.revision }}>
                        <WorkAnswerMarkdown>{doc.content.body || doc.content.markdown}</WorkAnswerMarkdown>
                    </ChatReportContext.Provider>
                )}
                {group && !evidence.length && <Unavailable />}
                {evidence.map(item => (
                    <section key={item.artifactId} className="space-y-1 rounded-md border p-3">
                        <h4 className="font-medium">{item.title}</h4>
                        {refs?.find(ref => ref.artifactId === item.artifactId)?.explanation}
                        {item.sql && <SmartCodeBlock value={item.sql} type="sql" maxHeightClassName="max-h-56" />}
                    </section>
                ))}
            </div>
            <div className="flex justify-end">
                {onOpenReport ? (
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            onClose();
                            onOpenReport(id, doc.revision);
                        }}
                    >
                        {t('Report')}
                        <ArrowUpRight />
                    </Button>
                ) : (
                    <OpenPage href={href} label={t('Report')} />
                )}
            </div>
        </>
    );
}

function WorkPreview({ target }: { target: Extract<ChatTarget, { kind: 'run' | 'work' }> }) {
    const t = useTranslations('ChatLinks');
    const org = useOrganizationId();
    const { organization } = useParams<{ organization: string }>();
    const { kind, id } = target;
    const query = useQuery({
        ...fresh,
        queryKey: ['chat-work-preview', org, kind, id],
        queryFn: async ({ signal }) => {
            if (kind === 'run') {
                const { work, workspaceHref } = await workRequest<{ work: AgentRunWorkLike; workspaceHref?: string }>(
                    '/api/chat/run-activity?workId=' + encodeURIComponent(id),
                    undefined,
                    signal,
                );
                if (work.workId !== id) throw new Error('Unexpected run');
                const summary = getAgentRunSummary(work.metadata);
                return {
                    title: work.title,
                    details: summary?.findings.join('\n') || summary?.summaryTitle || work.status,
                    href: buildAgentRunDetailPath(organization, id),
                    workspaceHref,
                };
            }
            const { data } = await workRequest<{ data: { session: { id: string; title?: string }; messages: unknown[] } }>(
                '/api/chat/session/' + encodeURIComponent(id),
                undefined,
                signal,
            );
            if (data.session.id !== id) throw new Error('Unexpected conversation');
            return {
                title: data.session.title,
                details: t('Messages', { count: data.messages.length }),
                href: '/' + encodeURIComponent(organization) + '/work?chat=' + encodeURIComponent(id),
            };
        },
    });
    if (query.isFetching || query.isPending) return <DelayedLoader label={t('Loading')} />;
    if (!query.isSuccess) return <Unavailable retry={() => void query.refetch()} />;
    return (
        <>
            <div className="min-h-0 overflow-auto text-sm">
                <h3 className="break-words font-semibold">{query.data.title}</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{query.data.details}</p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
                {query.data.workspaceHref && <OpenPage href={query.data.workspaceHref} label={t('Workspace')} />}
                <OpenPage href={query.data.href} label={kind === 'run' ? t('Run') : t('Work')} />
            </div>
        </>
    );
}

export function ChatPreview({ target, title, onClose, onOpenReport }: Props) {
    const t = useTranslations('ChatLinks');
    const [page, setPage] = useState(0);
    const openTab = useRef<HTMLAnchorElement>(null);
    if (target.kind === 'knowledge') return <KnowledgePreviewDialog preview={{ ...target, kind: target.type, title }} onClose={onClose} />;
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open) onClose();
            }}
        >
            {target.kind === 'external' ? (
                <DialogContent
                    aria-describedby={undefined}
                    onOpenAutoFocus={event => {
                        // Keep the initial Escape keystroke in Dory, not in the cross-origin frame.
                        if (openTab.current) {
                            event.preventDefault();
                            openTab.current.focus();
                        }
                    }}
                    className="h-[85dvh] overflow-hidden p-0 sm:max-w-[90vw]"
                >
                    <WebPreview key={target.url} defaultUrl={target.url} className="min-h-0 min-w-0 border-0">
                        <WebPreviewNavigation className="gap-3 pe-12">
                            <Globe className="size-4 shrink-0 text-muted-foreground" />
                            <DialogTitle className="min-w-0 flex-1 truncate text-sm" title={target.url}>
                                {new URL(target.url).host}
                            </DialogTitle>
                            <Button size="sm" variant="outline" asChild>
                                <a ref={openTab} href={target.url} target="_blank" rel="noopener noreferrer">
                                    <ExternalLink />
                                    {t('Tab')}
                                </a>
                            </Button>
                        </WebPreviewNavigation>
                        <WebPreviewBody sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" title={t('Website')} />
                    </WebPreview>
                </DialogContent>
            ) : (
                <DialogContent aria-describedby={undefined} className="flex max-h-[85dvh] min-w-0 flex-col overflow-hidden sm:max-w-4xl">
                    <DialogHeader>
                        <DialogTitle className="truncate pe-8">{target.kind === 'report' ? t('ReportPreview') : title || t('Preview')}</DialogTitle>
                    </DialogHeader>
                    {target.kind === 'artifact' && (
                        <div className="min-h-0 overflow-auto">
                            <AgentArtifactPreview artifactId={target.id} page={page} onPageChange={setPage} showOriginal />
                        </div>
                    )}
                    {target.kind === 'report' && <ReportPreview report={target.report} onOpenReport={onOpenReport} onClose={onClose} />}
                    {(target.kind === 'work' || target.kind === 'run') && <WorkPreview target={target} />}
                    {target.kind === 'page' && (
                        <>
                            <p className="break-all text-sm text-muted-foreground">{target.path}</p>
                            <OpenPage href={target.path} label={t('Open')} />
                        </>
                    )}
                    {target.kind === 'unavailable' && <Unavailable />}
                </DialogContent>
            )}
        </Dialog>
    );
}
