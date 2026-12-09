'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { FileCode2, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { KnowledgeCitation } from '@dory/shared/types/knowledge-citation';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Button } from '@/registry/new-york-v4/ui/button';

const SourceViewer = dynamic(() => import('@/app/(app)/[organization]/knowledge/knowledge-sources-panel').then(module => module.SourceViewer));

const MarkdownViewer = dynamic(() => import('@/components/ai-elements/message').then(module => module.MessageResponse));

const SmartCodeBlock = dynamic(() => import('@/components/@dory/ui/code-block/code-block').then(module => module.SmartCodeBlock));

export type KnowledgePreview = {
    kind: 'sources' | 'queries' | 'guide';
    knowledgeModelId: string;
    id: string;
    title: string;
};

function KnowledgeTextPreview({ preview, organization, onClose }: { preview: KnowledgePreview; organization: string; onClose: () => void }) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    const overview = useTranslations('SqlConsole.Overview');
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
                </DialogHeader>
                {query.isPending || query.isFetching ? (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t('ViewerLoading')}
                    </p>
                ) : query.isError ? (
                    <div role="alert" className="flex items-center gap-3 text-sm">
                        {t('ViewerLoadFailed')}
                        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                            {t('ViewerRetry')}
                        </Button>
                    </div>
                ) : preview.kind === 'guide' ? (
                    <div className="max-h-[65dvh] overflow-auto">
                        <MarkdownViewer mode="static">{query.data}</MarkdownViewer>
                    </div>
                ) : (
                    <SmartCodeBlock value={query.data} type="sql" copyLabel={overview('CopySql')} className="min-w-0" maxHeightClassName="max-h-[65dvh]" />
                )}
            </DialogContent>
        </Dialog>
    );
}

export function KnowledgePreviewDialog({ preview, onClose }: { preview: KnowledgePreview; onClose: () => void }) {
    const organization = useOrganizationId();
    return preview.kind === 'sources' ? (
        <SourceViewer organization={organization} knowledgeModelId={preview.knowledgeModelId} source={{ id: preview.id, fileName: preview.title }} onClose={onClose} />
    ) : (
        <KnowledgeTextPreview preview={preview} organization={organization} onClose={onClose} />
    );
}

export function KnowledgeCitations({ citations }: { citations?: KnowledgeCitation[] }) {
    const [preview, setPreview] = useState<(KnowledgePreview & { trigger: HTMLButtonElement }) | null>(null);
    if (!citations?.length) return null;

    function closePreview() {
        setPreview(null);
        requestAnimationFrame(() => preview?.trigger.focus());
    }

    return (
        <>
            <ul className="flex min-w-0 flex-wrap gap-1.5">
                {citations.map((source, index) => {
                    const asset = /^dory:\/\/knowledge\/([^/]+)\/(sources|queries)\/([^/]+)$/.exec(source.ref);
                    const kind = asset?.[2];
                    const duplicate = citations.some((other, n) => n !== index && other.title === source.title);
                    const label = duplicate ? `${source.title} (${citations.slice(0, index + 1).filter(other => other.title === source.title).length})` : source.title;
                    const title = `${label} · ${source.revision.slice(0, 12)}`;
                    return (
                        <li className="min-w-0 max-w-full" key={source.ref}>
                            {asset && (kind === 'sources' || kind === 'queries') ? (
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
                                            knowledgeModelId: decodeURIComponent(asset[1]!),
                                            id: decodeURIComponent(asset[3]!),
                                            title: source.title,
                                            trigger: event.currentTarget,
                                        })
                                    }
                                >
                                    {kind === 'sources' ? <FileText aria-hidden="true" /> : <FileCode2 aria-hidden="true" />}
                                    <span className="truncate">{label}</span>
                                </Button>
                            ) : (
                                <Button size="xs" variant="secondary" className="max-w-full" asChild>
                                    <a href={source.deepLink} title={title}>
                                        <FileCode2 aria-hidden="true" />
                                        <span className="truncate">{label}</span>
                                    </a>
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
