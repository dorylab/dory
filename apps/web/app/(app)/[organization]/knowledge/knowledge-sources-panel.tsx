'use client';

import { ChatLink } from '@/components/work-documents/chat-link';
import { WorkAnswerMarkdown } from '@/components/work-documents/work-answer-markdown';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { IconBrandGithub } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FileText, Pencil, Trash2, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { executeActionClient } from '@/lib/actions/client';

import { wholeFolder, type SyncRule, type SyncEntry } from '@dory/shared/utils/knowledge-sync-selection';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useConnectorError } from './use-connector-error';
import { SyncSelectionTree } from './sync-selection-tree';
import { knowledgeSourceDisplayName } from './knowledge-source-display';
import type { KnowledgeConnectorView } from './linear-connector-dialog';

type DataSource = { connectionId: string; name: string; type: string; engine: string };
export type KnowledgeSourceSummary = {
    currentRevision?: number | null;
    systemRole?: 'analysis_rules' | null;
    id: string;
    organizationId: string;
    knowledgeModelId: string;
    connectionId: string | null;
    folderId: string | null;
    projectId: string | null;
    projectName: string | null;
    fileName: string;
    format: 'markdown' | 'yaml' | 'text';
    byteSize: number;
    createdBy: string | null;
    createdAt: string;
    updatedAt: string;
    connectorId: string | null;
    connectorProvider: 'github' | 'linear' | 'local' | 'drive' | 'notion' | null;
    sourceUrl: string | null;
    remotePath: string | null;
    folderTrail?: { id: string; name: string }[] | null;
};
type KnowledgeSource = KnowledgeSourceSummary & { contentText: string; remoteRevision: string | null };
type PendingFile = { file: File; connectionId: string | null };
type GitHubRepository = { id: string; fullName: string; defaultBranch: string; private: boolean };
const MAX_FILE_BYTES = 10_000_000;
const MAX_FILES_PER_UPLOAD = 20;
const SUPPORTED_FILE_NAME = /\.(md|markdown|ya?ml|txt)$/i;
const MonacoYamlEditor = dynamic(() => import('@/components/@dory/ui/monaco-editor'), {
    ssr: false,
    loading: () => <div className="h-full animate-pulse bg-muted" />,
});
export const MarkdownViewer = dynamic(() => import('@/components/ai-elements/message').then(module => module.MessageResponse), { ssr: false });

const knowledgeSourcesKey = (knowledgeModelId: string) => ['knowledge-model', knowledgeModelId, 'knowledge-sources'] as const;

function formatBytes(bytes: number) {
    if (bytes < 1_000) return `${bytes} B`;
    if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
    return `${(bytes / 1_000).toFixed(bytes < 10_000 ? 1 : 0)} KB`;
}

function ScopeSelect({
    value,
    dataSources,
    onChange,
    disabled,
    className = 'w-full',
}: {
    value: string | null;
    dataSources: DataSource[];
    onChange: (value: string | null) => void;
    disabled?: boolean;
    className?: string;
}) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    return (
        <Select disabled={disabled} value={value ?? '__shared__'} onValueChange={selected => selected !== null && onChange(selected === '__shared__' ? null : selected)}>
            <SelectTrigger className={className}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="__shared__">{t('Shared')}</SelectItem>
                {dataSources.map(source => (
                    <SelectItem key={source.connectionId} value={source.connectionId}>
                        {source.name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

export const markdownFileAccept = '.md,.markdown,text/markdown';

export function useAcceptedUploadFiles(markdownOnly: boolean) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    return (selected: File[]) => {
        return selected.slice(0, MAX_FILES_PER_UPLOAD).filter(file => {
            if (!(markdownOnly ? /\.(md|markdown)$/i : SUPPORTED_FILE_NAME).test(file.name)) {
                toast.error(t('Unsupported', { name: file.name }));
                return false;
            }
            if (file.size > MAX_FILE_BYTES) {
                toast.error(t('TooLarge', { name: file.name }));
                return false;
            }
            return true;
        });
    };
}

function mergeUploadFiles(current: PendingFile[], selected: File[]) {
    const byName = new Map(current.map(item => [item.file.name, item]));
    for (const file of selected) {
        if (!byName.has(file.name)) byName.set(file.name, { file, connectionId: null });
    }
    return [...byName.values()].slice(0, MAX_FILES_PER_UPLOAD);
}

export function UploadSourcesDialog({
    open,
    onOpenChange,
    organization,
    knowledgeModelId,
    dataSources,
    folderId,
    targetPath,
    onUploaded,
    markdownOnly = false,
    initialFiles = [],
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    organization: string;
    knowledgeModelId: string;
    dataSources: DataSource[];
    folderId?: string | null;
    targetPath?: string;
    onUploaded?: () => void;
    markdownOnly?: boolean;
    initialFiles?: File[];
}) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    const docs = useTranslations('Knowledge.Documents');
    const queryClient = useQueryClient();
    const inputRef = useRef<HTMLInputElement | null>(null);
    const acceptFiles = useAcceptedUploadFiles(markdownOnly);
    const [files, setFiles] = useState<PendingFile[]>(() => mergeUploadFiles([], initialFiles));

    const addFiles = (selected: File[]) => {
        const accepted = acceptFiles(selected);
        setFiles(current => mergeUploadFiles(current, accepted));
    };

    const upload = useMutation({
        mutationFn: async () => {
            const results = await Promise.allSettled(
                files.map(async ({ file, connectionId }) =>
                    executeActionClient<KnowledgeSource>(
                        'knowledge.createKnowledgeSource',
                        { knowledgeModelId, folderId, fileName: file.name, contentText: await file.text(), connectionId },
                        { organizationId: organization },
                    ),
                ),
            );
            return {
                uploadedNames: results.flatMap((result, index) => (result.status === 'fulfilled' ? [files[index]!.file.name] : [])),
                errors: results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => String(result.reason)),
            };
        },
        onSuccess: async result => {
            if (result.uploadedNames.length) await queryClient.invalidateQueries({ queryKey: knowledgeSourcesKey(knowledgeModelId), exact: true });
            if (result.uploadedNames.length) toast.success(t('Uploaded', { count: result.uploadedNames.length }));
            result.errors.forEach(error => toast.error(error));
            if (!result.errors.length) {
                setFiles([]);
                onUploaded?.();
                onOpenChange(false);
            } else {
                const uploadedNames = new Set(result.uploadedNames);
                setFiles(current => current.filter(file => !uploadedNames.has(file.file.name)));
            }
        },
    });

    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                if (upload.isPending) return;
                onOpenChange(next);
            }}
        >
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t('UploadTitle')}</DialogTitle>
                    <DialogDescription className="break-words">
                        {targetPath !== undefined ? docs('TargetFolder', { path: targetPath }) : markdownOnly ? docs('Upload') : t('UploadDescription')}
                    </DialogDescription>
                </DialogHeader>
                <button
                    type="button"
                    className="flex min-h-36 w-full flex-col items-center justify-center rounded-md border border-dashed bg-muted/20 px-6 text-center transition-colors hover:bg-muted/35"
                    disabled={upload.isPending}
                    onClick={() => inputRef.current?.click()}
                    onDragOver={event => event.preventDefault()}
                    onDrop={event => {
                        event.preventDefault();
                        if (!upload.isPending) addFiles(Array.from(event.dataTransfer.files));
                    }}
                >
                    <Upload className="size-5" />
                    <span className="mt-3 text-sm font-medium">{t('Drop')}</span>
                    <span className="mt-1 text-xs text-muted-foreground">{markdownOnly ? docs('UploadLimits') : t('Limits')}</span>
                    <input
                        ref={inputRef}
                        type="file"
                        multiple
                        accept={markdownOnly ? markdownFileAccept : '.md,.markdown,.yaml,.yml,.txt,text/markdown,text/plain,application/yaml,text/yaml'}
                        className="hidden"
                        onChange={event => {
                            const selected = Array.from(event.target.files ?? []);
                            event.target.value = '';
                            addFiles(selected);
                        }}
                    />
                </button>
                {files.length ? (
                    <div className="max-h-64 divide-y overflow-y-auto rounded-md border">
                        {files.map(({ file, connectionId }) => (
                            <div key={file.name} className="flex items-center gap-3 p-3">
                                <FileText className="size-4 shrink-0 text-muted-foreground" />
                                <div className="min-w-0 flex-1">
                                    <div className="truncate text-sm font-medium">{file.name}</div>
                                    <div className="text-xs text-muted-foreground">{formatBytes(file.size)}</div>
                                </div>
                                <ScopeSelect
                                    disabled={upload.isPending}
                                    value={connectionId}
                                    dataSources={dataSources}
                                    onChange={connectionId => setFiles(current => current.map(item => (item.file.name === file.name ? { ...item, connectionId } : item)))}
                                    className="w-48 shrink-0"
                                />
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    disabled={upload.isPending}
                                    aria-label={t('RemoveFile', { name: file.name })}
                                    onClick={() => setFiles(current => current.filter(item => item.file.name !== file.name))}
                                >
                                    <Trash2 />
                                </Button>
                            </div>
                        ))}
                    </div>
                ) : null}
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={upload.isPending}>
                        {t('Cancel')}
                    </Button>
                    <Button onClick={() => upload.mutate()} disabled={!files.length || upload.isPending}>
                        {upload.isPending ? t('Uploading') : t('UploadCount', { count: files.length })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function SourceViewer({
    previewHref,
    source: initialSource,
    organization,
    knowledgeModelId,
    onClose,
    onEdit,
    onHistory,
    title: requestedTitle,
}: {
    previewHref?: string;
    source: KnowledgeSourceSummary | Pick<KnowledgeSourceSummary, 'id' | 'fileName'>;
    organization: string;
    knowledgeModelId: string;
    onClose?: () => void;
    onEdit?: () => void;
    onHistory?: (revision: number) => void;
    title?: string;
}) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    const docs = useTranslations('Knowledge.Documents');
    const history = useTranslations('KnowledgeHistory');
    const links = useTranslations('ChatLinks');
    const summary = 'updatedAt' in initialSource ? initialSource : undefined;
    const detail = useQuery({
        queryKey: [...knowledgeSourcesKey(knowledgeModelId), initialSource.id, organization, summary?.updatedAt, 'viewer'],
        queryFn: () =>
            executeActionClient<KnowledgeSource>(
                'knowledge.getKnowledgeSource',
                { knowledgeModelId, id: initialSource.id, viewed: !previewHref },
                { organizationId: organization },
            ),
        refetchOnMount: 'always',
        retry: false,
    });

    const source = previewHref && (detail.isFetching || detail.isError) ? undefined : (detail.data ?? summary);
    const title = requestedTitle ?? knowledgeSourceDisplayName(source ?? initialSource);
    const rules = source?.systemRole === 'analysis_rules';
    const actions = (
        <>
            {previewHref && detail.isSuccess && !detail.isFetching && (
                <Link prefetch={false} href={previewHref} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                    {links('Knowledge')}
                </Link>
            )}
            {onHistory && source?.currentRevision && !source.connectorId && (
                <Button variant="outline" size="sm" onClick={() => onHistory(source.currentRevision!)}>
                    {history('Title')} · v{source.currentRevision}
                </Button>
            )}
            {onEdit && source && !source.connectorId && source.format === 'markdown' && (
                <Button variant="outline" size="sm" onClick={onEdit}>
                    <Pencil />
                    {t('Edit')}
                </Button>
            )}
            {source?.sourceUrl ? (
                previewHref ? (
                    <ChatLink className={buttonVariants({ variant: 'outline', size: 'sm' })} href={source.sourceUrl}>
                        <ExternalLink /> {t('OpenOriginal')}
                    </ChatLink>
                ) : (
                    <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={source.sourceUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink /> {t('OpenOriginal')}
                    </a>
                )
            ) : null}
        </>
    );
    const content = (
        <>
            {source && (
                <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {source.format !== 'markdown' && <Badge variant="outline">{source.format}</Badge>}
                    <span>
                        {source.connectorProvider === 'github'
                            ? 'GitHub'
                            : source.connectorProvider === 'linear'
                              ? 'Linear'
                              : source.connectorProvider === 'notion'
                                ? 'Notion'
                                : source.connectorProvider === 'drive'
                                  ? 'Google Drive'
                                  : t('ViewerLocalSource')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={source.updatedAt}>{new Date(source.updatedAt).toLocaleString()}</time>
                    {detail.data?.remoteRevision ? <span className="break-all">{t('SyncedRevision', { revision: detail.data.remoteRevision })}</span> : null}
                </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border bg-card p-4">
                {detail.isFetching || detail.isPending ? (
                    <div className="space-y-3" role="status" aria-label={t('ViewerLoading')}>
                        <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
                        <div className="h-4 w-full animate-pulse rounded bg-muted" />
                        <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
                    </div>
                ) : detail.isError ? (
                    <div className="flex flex-col items-start gap-3 text-sm" role="alert">
                        <p>{t('ViewerLoadFailed')}</p>
                        <Button variant="outline" size="sm" onClick={() => void detail.refetch()}>
                            {t('ViewerRetry')}
                        </Button>
                    </div>
                ) : !detail.data?.contentText ? (
                    <p className="text-sm text-muted-foreground">{t('ViewerEmpty')}</p>
                ) : detail.data.format === 'markdown' ? (
                    previewHref ? (
                        <WorkAnswerMarkdown>{detail.data.contentText}</WorkAnswerMarkdown>
                    ) : (
                        <MarkdownViewer mode="static">{detail.data.contentText}</MarkdownViewer>
                    )
                ) : (
                    <pre className="whitespace-pre-wrap break-words font-mono text-sm">{detail.data.contentText}</pre>
                )}
            </div>
        </>
    );
    if (!onClose)
        return (
            <section aria-label={title} className="min-w-0 space-y-4">
                <header className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                        <h3 className="break-words text-lg font-semibold">{title}</h3>
                        {rules && <p className="text-xs text-muted-foreground">{docs('RulesScope')}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">{actions}</div>
                </header>
                {content}
            </section>
        );
    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent className="flex h-[min(48rem,calc(100dvh-2rem))] w-[calc(100vw-2rem)] flex-col sm:max-w-4xl">
                <DialogHeader className="shrink-0">
                    <DialogTitle className="break-words pr-8">{title}</DialogTitle>
                    <DialogDescription>{t('ViewerDescription')}</DialogDescription>
                </DialogHeader>
                {content}
                <DialogFooter className="shrink-0">
                    {actions}
                    <Button variant="outline" size="sm" onClick={onClose}>
                        {t('ViewerClose')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const documentTemplates = ['blank', 'readme', 'metric', 'glossary'] as const;
type DocumentTemplate = (typeof documentTemplates)[number];

export function SourceEditor({
    source,
    open,
    onOpenChange,
    organization,
    knowledgeModelId,
    dataSources,
    folderId,
    targetPath,
    onSaved,
    inline = false,
    onDirtyChange,
}: {
    source: KnowledgeSourceSummary | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    organization: string;
    knowledgeModelId: string;
    dataSources: DataSource[];
    folderId?: string | null;
    targetPath?: string;
    onSaved?: () => void;
    inline?: boolean;
    onDirtyChange?: (dirty: boolean) => void;
}) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    const docs = useTranslations('Knowledge.Documents');
    const [title, setTitle] = useState('');
    const queryClient = useQueryClient();
    const detail = useQuery({
        queryKey: [...knowledgeSourcesKey(knowledgeModelId), source?.id],
        queryFn: () => executeActionClient<KnowledgeSource>('knowledge.getKnowledgeSource', { knowledgeModelId, id: source!.id }, { organizationId: organization }),
        enabled: Boolean(source && open),
    });
    const [draft, setDraft] = useState<{ value: string; revision?: number }>();
    const history = useTranslations('KnowledgeHistory');
    const changed = draft?.revision != null && detail.data?.currentRevision != null && draft.revision !== detail.data.currentRevision;
    const setContentText = (value: string) => setDraft(previous => ({ value, revision: previous?.revision ?? detail.data?.currentRevision ?? undefined }));
    const [newDocumentConnectionId, setNewDocumentConnectionId] = useState<string | null>(null);
    const contentText = draft?.value ?? detail.data?.contentText ?? '';
    const [template, setTemplate] = useState<DocumentTemplate>('blank');
    const [replacement, setReplacement] = useState<DocumentTemplate | null>(null);
    const rules = source?.systemRole === 'analysis_rules';
    const editorTitle = source ? knowledgeSourceDisplayName(source) : docs('Create');
    function templateContent(key: DocumentTemplate) {
        if (key === 'blank') return { name: '', body: '' };
        return { name: docs(`Templates.${key}.file`), body: docs(`Templates.${key}.body`) };
    }
    function applyTemplate(key: DocumentTemplate) {
        const { name, body } = templateContent(key);
        setTitle(name);
        setContentText(body);
        setTemplate(key);
        setReplacement(null);
    }
    const dirty = !!detail.data && contentText !== detail.data.contentText;
    useEffect(() => {
        onDirtyChange?.(dirty);
    }, [dirty, onDirtyChange]);
    const save = useMutation({
        mutationFn: () =>
            executeActionClient<KnowledgeSource>(
                source ? 'knowledge.updateKnowledgeSource' : 'knowledge.createKnowledgeSource',
                source
                    ? {
                          knowledgeModelId,
                          id: source.id,
                          contentText,
                          expectedRevision: draft?.revision ?? detail.data?.currentRevision ?? undefined,
                          connectionId: detail.data?.connectionId ?? null,
                      }
                    : {
                          knowledgeModelId,
                          folderId,
                          fileName: /\.(md|markdown)$/i.test(title.trim()) ? title.trim() : title.trim() + '.md',
                          contentText,
                          connectionId: newDocumentConnectionId,
                      },
                { organizationId: organization },
            ),
        onSuccess: updated => {
            const key = knowledgeSourcesKey(knowledgeModelId);
            queryClient.setQueryData([...key, updated.id], updated);
            queryClient.setQueryData([...key, updated.id, organization, updated.updatedAt, 'viewer'], updated);
            const { contentText: _body, remoteRevision: _revision, ...summary } = updated;
            queryClient.setQueryData<{ sources: KnowledgeSourceSummary[] }>(
                key,
                previous => previous && { sources: [summary, ...previous.sources.filter(item => item.id !== updated.id)] },
            );
            void queryClient.invalidateQueries({ queryKey: ['knowledge-model', knowledgeModelId] });
            void queryClient.invalidateQueries({ queryKey: ['knowledge-history', organization, knowledgeModelId, updated.id] });
            void queryClient.invalidateQueries({ queryKey: ['knowledge-directory-search'] });
            toast.success(t('Saved'));
        },
        onError: error => toast.error(error instanceof Error ? error.message : t('SaveFailed')),
    });

    const form = (
        <>
            {!source && (
                <label className="grid gap-1.5 text-sm font-medium">
                    {docs('Template')}
                    <Select
                        value={template}
                        disabled={save.isPending}
                        onValueChange={value => {
                            if (value === null) return;
                            const key = documentTemplates.find(item => item === value);
                            if (!key || key === template) return;
                            const previous = templateContent(template);
                            if (title !== previous.name || contentText !== previous.body) setReplacement(key);
                            else applyTemplate(key);
                        }}
                    >
                        <SelectTrigger aria-label={docs('Template')}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {documentTemplates.map(key => (
                                <SelectItem key={key} value={key}>
                                    {docs(`Templates.${key}.label`)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </label>
            )}
            <AlertDialog open={replacement !== null} onOpenChange={open => !open && setReplacement(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{docs('ReplaceTemplate')}</AlertDialogTitle>
                        <AlertDialogDescription>{docs('ReplaceDraft')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => replacement && applyTemplate(replacement)}>{docs('Replace')}</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            {!source ? <Input aria-label={docs('Title')} placeholder={docs('Title')} value={title} maxLength={237} onChange={event => setTitle(event.target.value)} /> : null}
            {!source && <ScopeSelect disabled={save.isPending} value={newDocumentConnectionId} dataSources={dataSources} onChange={setNewDocumentConnectionId} />}
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
                {detail.isLoading ? (
                    <div className="h-full animate-pulse bg-muted" />
                ) : detail.isError && !detail.data ? (
                    <div role="alert" className="space-y-2 p-4 text-sm">
                        <p>{t('ViewerLoadFailed')}</p>
                        <Button variant="outline" size="sm" onClick={() => void detail.refetch()}>
                            {t('ViewerRetry')}
                        </Button>
                    </div>
                ) : source?.format === 'yaml' ? (
                    <MonacoYamlEditor
                        height="100%"
                        language="yaml"
                        value={contentText}
                        onChange={value => setContentText(value ?? '')}
                        options={{
                            automaticLayout: true,
                            minimap: { enabled: false },
                            fontSize: 13,
                            lineNumbers: 'off',
                            lineNumbersMinChars: 0,
                            scrollBeyondLastLine: false,
                            tabSize: 2,
                            wordWrap: 'on',
                        }}
                    />
                ) : (
                    <Textarea
                        disabled={save.isPending}
                        aria-label={source?.format === 'text' ? knowledgeSourceDisplayName(source) : docs('Body')}
                        className="h-full resize-none rounded-none border-0 font-mono focus-visible:ring-0"
                        value={contentText}
                        onChange={event => setContentText(event.target.value)}
                    />
                )}
            </div>
            {changed && !save.isPending && (
                <p role="alert" className="text-sm text-destructive">
                    {history('Changed')}
                </p>
            )}
            <DialogFooter className="shrink-0">
                <Button variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>
                    {t('Cancel')}
                </Button>
                <Button
                    onClick={() =>
                        save.mutate(undefined, {
                            onSuccess: () => {
                                onSaved?.();
                                onOpenChange(false);
                            },
                        })
                    }
                    disabled={
                        changed ||
                        (source ? !detail.data : !title.trim() || !contentText.trim()) ||
                        save.isPending ||
                        new TextEncoder().encode(contentText).byteLength > MAX_FILE_BYTES
                    }
                >
                    {save.isPending ? t('Saving') : t('Save')}
                </Button>
            </DialogFooter>
        </>
    );
    if (inline && source)
        return (
            <section aria-label={editorTitle} className="flex min-h-80 h-[min(42rem,70dvh)] min-w-0 flex-col gap-4">
                <div>
                    <h3 className="break-words text-lg font-semibold">{editorTitle}</h3>
                    {rules && <p className="text-xs text-muted-foreground">{docs('RulesScope')}</p>}
                </div>
                {form}
            </section>
        );
    return (
        <Dialog open={open} onOpenChange={next => !save.isPending && onOpenChange(next)}>
            <DialogContent className="flex h-[min(42rem,calc(100dvh-2rem))] flex-col sm:max-w-3xl">
                <DialogHeader className="shrink-0">
                    <DialogTitle>{editorTitle}</DialogTitle>
                    <DialogDescription className="break-words">{targetPath !== undefined ? docs('TargetFolder', { path: targetPath }) : t('EditorDescription')}</DialogDescription>
                </DialogHeader>
                {form}
            </DialogContent>
        </Dialog>
    );
}

export function GitHubConnectorDialog({
    open,
    onOpenChange,
    organization,
    knowledgeModelId,
    connector,
    reconnect,
    installationId,
    connectionState,
    onConnected,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    organization: string;
    knowledgeModelId: string;
    connector?: Extract<KnowledgeConnectorView, { provider: 'github' }>;
    reconnect?: Extract<KnowledgeConnectorView, { provider: 'github' }>;
    installationId: string;
    connectionState: string;
    onConnected: () => void;
}) {
    const connectorError = useConnectorError();
    const t = useTranslations('Knowledge.KnowledgeSources');
    const [repositoryId, setRepositoryId] = useState('');
    const previous = connector ? (connector.syncSelection ?? wholeFolder) : undefined;
    const [rules, setRules] = useState<SyncRule[]>(previous ?? []);
    const client = useQueryClient();
    const hasInstallation = Boolean(connector || (installationId && connectionState));
    const desktopReconnect = reconnect && { connectorId: reconnect.id, revision: reconnect.configRevision };
    const setup = useQuery({
        queryKey: ['github-connector-setup', organization, knowledgeModelId, desktopReconnect],
        queryFn: () =>
            executeActionClient<{ configured: boolean; manualOnly: boolean; externalBrowser?: boolean; installUrl: string | null; reason?: 'not_configured' | 'unreachable' }>(
                'knowledge.getGitHubConnectorSetup',
                { knowledgeModelId, desktopReconnect },
                { organizationId: organization },
            ),
        enabled: open && !hasInstallation,
        gcTime: 0,
    });
    const repositories = useQuery({
        queryKey: ['github-connector-repositories', organization, knowledgeModelId, installationId, connectionState],
        queryFn: () =>
            executeActionClient<{ repositories: GitHubRepository[]; reconnect?: boolean }>(
                'knowledge.listGitHubRepositories',
                { knowledgeModelId, installationId, connectionState },
                { organizationId: organization },
            ),
        enabled: open && Boolean(installationId && connectionState),
        gcTime: 0,
    });
    const reconnectRepository = repositories.data?.reconnect ? repositories.data.repositories[0]?.fullName : reconnect?.repositoryFullName;
    const selectedRepository = repositories.data?.repositories.find(repository => repository.id === repositoryId);
    const source = connector ? { knowledgeModelId, connectorId: connector.id } : { knowledgeModelId, installationId, connectionState, repositoryId };
    async function list(parent: string) {
        const children = await client.fetchQuery({
            queryKey: ['github-sync-catalogue', organization, source, connector?.configRevision],
            staleTime: 60_000,
            queryFn: async ({ signal }) => {
                const { entries } = await executeActionClient<{ entries: SyncEntry[] }>('knowledge.listGitHubEntries', source, { organizationId: organization, signal });
                const groups = new Map<string, SyncEntry[]>();
                for (const entry of entries) {
                    const split = entry.id.lastIndexOf('/');
                    const parentId = split < 0 ? '' : entry.id.slice(0, split);
                    const siblings = groups.get(parentId) ?? [];
                    siblings.push(entry);
                    groups.set(parentId, siblings);
                }
                return groups;
            },
        });
        return children.get(parent) ?? [];
    }
    const create = useMutation({
        mutationFn: () =>
            executeActionClient<{ id: string }>(
                repositories.data?.reconnect ? 'knowledge.reconnectGitHubConnector' : connector ? 'knowledge.editGitHubSelection' : 'knowledge.createGitHubConnector',
                repositories.data?.reconnect
                    ? { knowledgeModelId, installationId, connectionState }
                    : { ...source, revision: connector?.configRevision, syncSelection: rules, rootPath: '' },
                { organizationId: organization },
            ),
        onSuccess: () => {
            toast.success(t('ConnectorSyncQueued'));
            onConnected();
            onOpenChange(false);
        },
        onError: error => toast.error(error instanceof Error ? connectorError(error) : t('GitHubCreateFailed')),
    });

    const loadError = setup.error ?? repositories.error;
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <IconBrandGithub className="size-5" /> {t(reconnectRepository ? 'GitHubReconnect' : 'GitHubTitle')}
                    </DialogTitle>
                    <DialogDescription>{reconnectRepository ? t('GitHubReconnectDescription', { repository: reconnectRepository }) : t('GitHubDescription')}</DialogDescription>
                </DialogHeader>
                {loadError && (
                    <p role="alert" className="text-sm text-destructive">
                        {connectorError(loadError)}
                    </p>
                )}
                {setup.isLoading ? <div className="h-28 animate-pulse rounded-md bg-muted" /> : null}
                {repositories.isLoading && <DelayedLoader label={t('GitHubLoadingRepositories')} />}
                {!hasInstallation && setup.data && !setup.data.configured ? (
                    <div role="alert" className="space-y-3 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
                        <p>{t(setup.data.reason === 'unreachable' ? 'GitHubServiceUnreachable' : setup.data.manualOnly ? 'GitHubDesktopNotConfigured' : 'GitHubNotConfigured')}</p>
                        <Button size="sm" variant="outline" disabled={setup.isFetching} onClick={() => void setup.refetch()}>
                            {t('ViewerRetry')}
                        </Button>
                    </div>
                ) : null}
                {setup.data?.configured && !hasInstallation ? (
                    <div className="space-y-4 rounded-md border p-4">
                        <div>
                            <div className="font-medium">{t('GitHubInstallTitle')}</div>
                            <p className="mt-1 text-sm text-muted-foreground">{t('GitHubInstallDescription')}</p>
                        </div>
                        <Button
                            disabled={setup.isFetching}
                            onClick={async () => {
                                try {
                                    const { data } = await setup.refetch({ throwOnError: true });
                                    if (!data?.installUrl) return;
                                    if (data.externalBrowser && window.authBridge?.openExternal) {
                                        await window.authBridge.openExternal(data.installUrl);
                                    } else {
                                        window.location.assign(data.installUrl);
                                    }
                                } catch {
                                    toast.error(t('GitHubCreateFailed'));
                                }
                            }}
                        >
                            <IconBrandGithub /> {t(reconnect ? 'GitHubReconnect' : 'GitHubInstall')}
                        </Button>
                    </div>
                ) : null}
                {connector || (repositories.data && !repositories.data.reconnect) ? (
                    <div className="space-y-4">
                        {!connector && (
                            <div className="space-y-2">
                                <label className="text-sm font-medium">{t('GitHubRepository')}</label>
                                <Select
                                    value={repositoryId}
                                    onValueChange={value => {
                                        if (value === null) return;
                                        setRepositoryId(value);
                                        setRules([]);
                                    }}
                                >
                                    <SelectTrigger className="w-full">
                                        <SelectValue placeholder={t('GitHubSelectRepository')} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {repositories.data?.repositories.map(repository => (
                                            <SelectItem key={repository.id} value={repository.id}>
                                                {repository.fullName} · {repository.defaultBranch}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        )}
                        {(connector || selectedRepository) && (
                            <SyncSelectionTree
                                key={connector?.id ?? repositoryId}
                                rootName={connector?.rootPath || connector?.repositoryFullName || selectedRepository!.fullName}
                                list={list}
                                previous={previous}
                                rules={rules}
                                onChange={setRules}
                                disabled={create.isPending}
                            />
                        )}
                    </div>
                ) : null}
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        {t('Cancel')}
                    </Button>
                    {connector || repositories.data ? (
                        <Button onClick={() => create.mutate()} disabled={(!repositories.data?.reconnect && !rules.some(r => r.include)) || create.isPending}>
                            {create.isPending ? t('GitHubConnecting') : t('GitHubConnectAndSync')}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
