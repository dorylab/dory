'use client';

import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { FileUIPart } from 'ai';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { Editor } from '@tiptap/core';
import { useParams } from 'next/navigation';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { ArrowUp, AtSign, FileText, Folder, ListPlus, Paperclip, Plus, ShieldCheck, Square, X } from 'lucide-react';

import { Button } from '@/registry/new-york-v4/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { requestedReportLayout } from '@/lib/chat-context/output-intent';
import { Loader } from '@/components/ai-elements/loader';
import {
    PromptInputActionMenu,
    PromptInputActionMenuContent,
    PromptInputActionMenuItem,
    PromptInputActionMenuTrigger,
    PromptInputTools,
} from '@/components/ai-elements/prompt-input';
import { DropdownMenuShortcut } from '@/registry/new-york-v4/ui/dropdown-menu';
import { attachmentAccept, validateAttachmentSizes, validateAttachmentHeader, attachmentLimits, attachmentMediaType, AttachmentError } from '@/lib/chat-context/attachments';
import { referenceKey, type ChatReference, type ChatSubmission, type MentionSpan } from '@/lib/chat-context/types';
import { useMutation } from '@tanstack/react-query';
import { storedAttachmentId } from '@/lib/chat-context/attachments';
import { useRecentReferences } from '@/lib/chat-context/use-recent-references';
import { mentionLabel, referenceInScope } from '@/lib/chat-context/mentions';
import type { MentionDraft } from '@/lib/chat-context/mention-document';
import type { ReportTarget } from '@/lib/chat-context/report-target';
import { SqlHandoffAttachment, useSqlHandoffPreview, WorkSqlContext } from './sql-handoff';
import type { useWorkWrites } from './write-permissions';
import { ResourceMentionEditor } from './resource-mention-editor';

const emptyDraft: MentionDraft = { text: '', references: [], mentionSpans: [] };

export function AgentComposer({
    text,
    onTextChange,
    onPreparing,
    onBeforeSubmit,
    onSubmit,
    onStop,
    onQueue,
    scope,
    writes,
    chatId = null,
    runIds = [],
    busy = false,
    disabled = false,
    ready = true,
    sourceNames = {},
    restoreDraft,
    onBranchSent,
    answerSource,
    onClearSource,
    reportTarget,
    missingTarget,
    onClearTarget,
    onDraftChange,
    children,
    toolbar,
}: {
    text: string;
    onTextChange: (text: string) => void;
    onPreparing?: (draft: ChatSubmission | null) => void;
    onBeforeSubmit: () => Promise<boolean>;
    onSubmit: (message: ChatSubmission) => Promise<boolean | void> | boolean | void;
    onStop?: () => void;
    onQueue?: (text: string) => boolean;
    scope: AnalysisScope;
    writes: ReturnType<typeof useWorkWrites>['composer'];
    chatId?: string | null;
    runIds?: string[];
    busy?: boolean;
    disabled?: boolean;
    ready?: boolean;
    sourceNames?: Record<string, string>;
    restoreDraft?: ChatSubmission | null;
    onBranchSent?: () => void;
    answerSource?: { id: string; preview: string } | null;
    onClearSource?: () => void;
    reportTarget?: ReportTarget | null;
    missingTarget?: boolean;
    onClearTarget?: () => void;
    onDraftChange?: (dirty: boolean) => void;
    children?: ReactNode;
    toolbar?: (locked: boolean) => ReactNode;
}) {
    const t = useTranslations('ChatComposer');
    const actions = useTranslations('WorkConversationActions');
    const layouts = useTranslations('ReportLayouts');
    const { organization } = useParams<{ organization: string }>();
    const [references, setReferences] = useState<ChatReference[]>([]);
    const [files, setFiles] = useState<FileUIPart[]>([]);
    const [reportMode, setReport] = useState(false);
    const report = Boolean(reportMode || answerSource);
    const [reading, setReading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [mentionSpans, setMentionSpans] = useState<MentionSpan[]>([]);
    // Keep the in-flight message intact for retry while allowing typing before the first response token.
    const nextDraft = useRef<MentionDraft>(emptyDraft);
    const [followup, setFollowup] = useState(emptyDraft);
    const changeFollowup = (draft: MentionDraft) => {
        nextDraft.current = draft;
        setFollowup(draft);
    };
    const applyDraft = (draft: MentionDraft) => {
        attemptId.current = null;
        onTextChange(draft.text);
        setReferences(draft.references);
        setMentionSpans(draft.mentionSpans);
    };
    // Replace only the generated first line. Keep user edits, attachments and inline mention positions.
    const layoutPrompt = useRef('');
    const chooseAnswerLayout = (layout: string) => {
        const old = layoutPrompt.current;
        const offset = old && (text === old || text.startsWith(old + '\n')) ? Math.min(text.length, old.length + 1) : 0;
        const rest = text.slice(offset);
        const prompt = layout === 'dashboard' ? actions('AnswerDashboardPrompt') : layout === 'document' ? actions('AnswerPrompt') : '';
        const prefix = prompt && rest ? prompt + '\n' : prompt;
        const shift = prefix.length - offset;
        layoutPrompt.current = prompt;
        applyDraft({ text: prefix + rest, references, mentionSpans: mentionSpans.map(span => ({ ...span, start: span.start + shift, end: span.end + shift })) });
    };
    const sqlT = useTranslations('SqlHandoff');
    const handoff = useContext(WorkSqlContext);
    const sqlHandoffId = restoreDraft?.sqlHandoffId;
    const preview = useSqlHandoffPreview(chatId, sqlHandoffId);
    const handoffInvalid = Boolean(sqlHandoffId && (!preview.data || preview.error || preview.isFetching));
    const dirty = Boolean(writes.retry || sqlHandoffId || followup.text.trim() || text.trim() || references.length || files.length || report || reading);
    useEffect(() => {
        if (!onDraftChange || !dirty) return;
        onDraftChange(true);
        return () => onDraftChange(false);
    }, [dirty, onDraftChange]);
    const editorRef = useRef<Editor | null>(null);
    const targeting = Boolean(reportTarget || missingTarget);
    const conflicting = targeting && (report || !!sqlHandoffId || references.some(reference => reference.kind === 'report') || references.length >= 20);
    const targetKey = reportTarget && referenceKey(reportTarget);
    useEffect(() => {
        if (targetKey || answerSource) editorRef.current?.commands.focus('end');
    }, [targetKey, answerSource]);
    const openPickerRef = useRef<(() => void) | null>(null);
    const mentionMenuSelected = useRef(false);
    const recents = useRecentReferences(organization);
    const invalidReferences = references.some(reference => !referenceInScope(reference, scope));
    const fileInput = useRef<HTMLInputElement>(null);
    const folderInput = useRef<HTMLInputElement>(null);
    const sending = useRef(false);
    const localFiles = useRef(new Map<string, File>());
    const uploadController = useRef<AbortController | null>(null);
    useEffect(
        () => () => {
            uploadController.current?.abort();
            for (const url of localFiles.current.keys()) URL.revokeObjectURL(url);
            localFiles.current.clear();
        },
        [],
    );
    const attemptId = useRef<string | null>(null);
    const restoredDraft = useRef<ChatSubmission | null>(null);
    useEffect(() => {
        if (!restoreDraft || restoreDraft === restoredDraft.current) return;
        restoredDraft.current = restoreDraft;
        attemptId.current = restoreDraft.id ?? null;
        // A SQL attachment should never replace an explanation or files already in the composer.
        if (restoreDraft.sqlHandoffId) {
            editorRef.current?.commands.focus('end');
            return;
        }
        let restoredText = restoreDraft.text;
        const spans = [...(restoreDraft.mentionSpans ?? [])];
        if (!restoreDraft.mentionSpans) {
            for (const reference of restoreDraft.references ?? []) {
                restoredText += restoredText ? ' ' : '';
                const start = restoredText.length;
                restoredText += mentionLabel(reference);
                spans.push({ start, end: restoredText.length, referenceKey: referenceKey(reference) });
            }
        }
        setMentionSpans(spans);
        onTextChange(restoredText);
        setFiles(restoreDraft.files);
        setReferences(restoreDraft.references ?? []);
        setReport(restoreDraft.outputIntent === 'report');
    }, [restoreDraft, onTextChange]);
    const discard = useMutation({
        mutationFn: async (file: FileUIPart) => {
            if (storedAttachmentId(file)) await fetch(file.url, { method: 'DELETE' });
        },
    });
    const upload = useMutation({
        mutationFn: async (file: FileUIPart | File) => {
            if (!(file instanceof File)) {
                if (storedAttachmentId(file)) return file;
                // Legacy restored drafts may still contain inline file parts.
                const original = localFiles.current.get(file.url);
                file = original ?? new File([await (await fetch(file.url)).blob()], file.filename ?? 'attachment');
            }
            const controller = new AbortController();
            uploadController.current = controller;
            const response = await fetch('/api/chat/attachments', {
                signal: controller.signal,
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream', 'X-Dory-Filename': encodeURIComponent(file.webkitRelativePath || file.name) },
                body: file,
            });
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || t('SendFailed'));
            return body.file as FileUIPart;
        },
    });
    const addFiles = async (selected: FileList | null) => {
        if (!selected || disabled) return;
        setReading(true);
        setError('');
        try {
            if (files.length + selected.length > attachmentLimits.count) throw new AttachmentError('limit');
            validateAttachmentSizes([
                ...files.map(file => ({ filename: file.filename, byteSize: (file as FileUIPart & { byteSize: number }).byteSize })),
                ...Array.from(selected, file => ({ filename: file.name, byteSize: file.size })),
            ]);
            const added: FileUIPart[] = [];
            try {
                for (const file of Array.from(selected)) {
                    const filename = file.webkitRelativePath || file.name;
                    const mediaType = attachmentMediaType(filename);
                    validateAttachmentHeader(filename, new Uint8Array(await file.slice(0, 16).arrayBuffer()));
                    const url = URL.createObjectURL(file);
                    localFiles.current.set(url, file);
                    added.push({ type: 'file', filename, mediaType, url, byteSize: file.size } as FileUIPart);
                }
            } catch (error) {
                for (const file of added) {
                    URL.revokeObjectURL(file.url);
                    localFiles.current.delete(file.url);
                }
                throw error;
            }
            const next = [...files, ...added];
            attemptId.current = null;
            setFiles(next);
        } catch (cause) {
            setError(
                cause instanceof AttachmentError
                    ? t(`AttachmentErrors.${cause.reason}`, { filename: cause.filename, size: (cause.byteSize / 1024 / 1024).toFixed(2) })
                    : t('ReadFailed'),
            );
        } finally {
            setReading(false);
            if (fileInput.current) fileInput.current.value = '';
            if (folderInput.current) folderInput.current.value = '';
        }
    };
    const showPendingDraft = submitting && Boolean(onPreparing);
    const enteringFollowup = Boolean(showPendingDraft && busy && onQueue);
    const entry = showPendingDraft ? followup : { text, references, mentionSpans };
    const queueable = Boolean(
        onQueue &&
        !disabled &&
        entry.text.trim() &&
        !entry.references.length &&
        !writes.pending &&
        (enteringFollowup || (!files.length && !report && !targeting && !sqlHandoffId && !reading && !submitting)),
    );
    const submit = async () => {
        if (busy && onQueue) {
            if (queueable && onQueue(entry.text)) {
                if (enteringFollowup) changeFollowup(emptyDraft);
                else applyDraft(emptyDraft);
                setError('');
            } else if (entry.text.trim()) setError(actions('TextOnly'));
            return;
        }
        if (
            missingTarget ||
            conflicting ||
            (reportTarget && !text.trim()) ||
            handoffInvalid ||
            invalidReferences ||
            sending.current ||
            busy ||
            disabled ||
            !ready ||
            reading ||
            writes.loading ||
            writes.pending ||
            upload.isPending ||
            (!text.trim() && !files.length && !references.length && !report && !sqlHandoffId)
        )
            return;
        sending.current = true;
        setSubmitting(true);
        setError('');
        attemptId.current ??= crypto.randomUUID();
        const draft = {
            id: attemptId.current,
            sourceMessageId: answerSource?.id,
            branchFrom: restoreDraft?.branchFrom,
            text: text.trim() ? text : answerSource ? actions('AnswerPrompt') : report ? t('ReportPrompt') : sqlHandoffId ? sqlT('Prompt') : t('AttachmentPrompt'),
            sqlHandoffId,
            files,
            references: reportTarget ? [...references, reportTarget] : references,
            mentionSpans,
            outputIntent: report ? ('report' as const) : ('answer' as const),
        };
        try {
            onPreparing?.(draft);
            if (!(await onBeforeSubmit())) return;
            const uploaded = [...files];
            for (let index = 0; index < uploaded.length; index++) {
                const previous = uploaded[index];
                uploaded[index] = await upload.mutateAsync(previous);
                if (localFiles.current.delete(previous.url)) URL.revokeObjectURL(previous.url);
                setFiles([...uploaded]);
            }
            onPreparing?.(null);
            const result = await onSubmit({ ...draft, files: uploaded, writeChoice: reportTarget?.visualMode || answerSource ? { mode: 'read' } : writes.choice });
            if (result !== false) {
                if (restoreDraft?.branchFrom) onBranchSent?.();
                if (reportTarget) onClearTarget?.();
                if (answerSource) {
                    layoutPrompt.current = '';
                    onClearSource?.();
                }
                if (result === true) recents.record(references);
                if (sqlHandoffId) handoff?.remove();
                applyDraft(nextDraft.current);
                changeFollowup(emptyDraft);
                setFiles([]);
                setReport(false);
            }
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : t('SendFailed'));
        } finally {
            onPreparing?.(null);
            sending.current = false;
            setSubmitting(false);
        }
    };
    const locked = disabled || reading || submitting || writes.pending;
    if (writes.retry) {
        return (
            <EditWriteRequest
                key={writes.retry.key + writes.retry.requestId}
                retry={writes.retry}
                disabled={locked || busy || !ready || writes.loading}
                onSend={async draft => {
                    if (!(await onBeforeSubmit())) return false;
                    return onSubmit({ ...draft, writeChoice: writes.choice });
                }}
            >
                {children}
            </EditWriteRequest>
        );
    }
    return (
        <form
            onSubmit={event => {
                event.preventDefault();
                void submit();
            }}
            className="relative rounded-2xl border bg-background shadow-sm transition-[border-color,box-shadow] focus-within:border-ring dark:bg-muted"
            data-testid="agent-composer"
        >
            {writes.notice}
            {children}
            {restoreDraft?.branchFrom && (
                <p role="status" className="px-3 pt-2 text-xs text-muted-foreground">
                    {actions('BranchNotice')}
                </p>
            )}
            {!showPendingDraft && followup.text.trim() && (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mx-3 mt-2 max-w-[90%] gap-2"
                    disabled={locked}
                    onClick={() => {
                        applyDraft(followup);
                        changeFollowup({ text, references, mentionSpans });
                        editorRef.current?.commands.focus('end');
                    }}
                >
                    {actions('SwapDraft')}
                    <span className="truncate text-muted-foreground">{followup.text}</span>
                </Button>
            )}
            {targeting && (
                <div className="flex items-center gap-2 px-3 pt-3 text-xs">
                    <span data-testid="work-report-target" className="inline-flex min-w-0 items-center gap-1 rounded-md border bg-muted px-2 py-1">
                        <FileText className="size-3 shrink-0" />
                        <span className="truncate">
                            {reportTarget && !reportTarget.visualMode
                                ? '@' + reportTarget.title + ' · v' + (reportTarget.version ?? reportTarget.revision)
                                : reportTarget
                                  ? actions(reportTarget.visualMode === 'edit' ? 'Edit' : 'Ask', {
                                        title: reportTarget.visualTitle || reportTarget.title,
                                        version: reportTarget.version ?? reportTarget.revision ?? '',
                                    })
                                  : actions('Missing')}
                        </span>
                        <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="size-5 shrink-0"
                            aria-label={actions('RemoveTarget')}
                            disabled={locked}
                            onClick={onClearTarget}
                        >
                            <X className="size-3" />
                        </Button>
                    </span>
                    {conflicting && (
                        <span role="alert" className="text-destructive">
                            {actions('Conflict')}
                        </span>
                    )}
                </div>
            )}
            {sqlHandoffId && (
                <SqlHandoffAttachment
                    preview={preview.data}
                    error={preview.error}
                    disabled={locked || busy}
                    onRemove={() => {
                        attemptId.current = null;
                        handoff?.remove();
                    }}
                />
            )}
            <input ref={fileInput} type="file" multiple accept={attachmentAccept} hidden onChange={event => void addFiles(event.target.files)} />
            <input ref={folderInput} type="file" multiple hidden {...{ webkitdirectory: '' }} onChange={event => void addFiles(event.target.files)} />
            {(report || files.length > 0) && (
                <div className="flex flex-wrap gap-2 px-3 pt-3">
                    {report && (
                        <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-muted px-2 py-1 text-xs">
                            <FileText className="size-3 shrink-0" />
                            <span className="truncate">{answerSource ? actions('AnswerSource', { preview: answerSource.preview }) : t('ReportMode')}</span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-5"
                                aria-label={t('Remove', { name: 'Report' })}
                                disabled={locked}
                                onClick={() => {
                                    attemptId.current = null;
                                    setReport(false);
                                    if (answerSource && layoutPrompt.current) chooseAnswerLayout('');
                                    onClearSource?.();
                                }}
                            >
                                <X className="size-3" />
                            </Button>
                        </span>
                    )}
                    {answerSource && (
                        <Select value={requestedReportLayout(text) ?? ''} onValueChange={value => value !== null && chooseAnswerLayout(value)} disabled={locked || busy}>
                            <SelectTrigger aria-label={layouts('layout')} size="sm" className="h-7 w-fit text-xs">
                                <SelectValue placeholder={layouts('layout')} />
                            </SelectTrigger>
                            <SelectContent
                                finalFocus={() => {
                                    editorRef.current?.commands.focus('end');
                                    return false;
                                }}
                            >
                                <SelectItem value="document">{layouts('document')}</SelectItem>
                                <SelectItem value="dashboard">{layouts('dashboard')}</SelectItem>
                            </SelectContent>
                        </Select>
                    )}
                    {files.map((file, index) => (
                        <span key={`${file.filename}:${index}`} className="inline-flex max-w-full items-center gap-2 rounded-md border px-2 py-1 text-xs">
                            {file.mediaType.startsWith('image/') ? (
                                <Image unoptimized width={40} height={40} src={file.url} alt={file.filename ?? ''} className="size-10 rounded object-cover" />
                            ) : (
                                <Paperclip className="size-3 shrink-0" />
                            )}
                            <span className="truncate">{file.filename}</span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-5 shrink-0"
                                aria-label={t('Remove', { name: file.filename ?? '' })}
                                disabled={locked}
                                onClick={() => {
                                    attemptId.current = null;
                                    if (localFiles.current.delete(file.url)) URL.revokeObjectURL(file.url);
                                    discard.mutate(file);
                                    setFiles(previous => previous.filter((_, i) => i !== index));
                                }}
                            >
                                <X className="size-3" />
                            </Button>
                        </span>
                    ))}
                </div>
            )}
            <ResourceMentionEditor
                draft={entry}
                onChange={showPendingDraft ? changeFollowup : applyDraft}
                onSubmit={() => void submit()}
                onError={setError}
                disabled={enteringFollowup ? disabled || writes.pending : locked}
                organization={organization}
                chatId={chatId}
                runIds={runIds}
                scope={scope}
                recent={recents.recent}
                sourceNames={sourceNames}
                editorRef={editorRef}
                openPickerRef={openPickerRef}
            />
            {invalidReferences && (
                <p role="alert" className="px-3 pb-2 text-sm text-destructive">
                    {t('Picker.OutOfScope')}
                </p>
            )}
            {error && (
                <p role="alert" className="px-3 pb-2 text-sm text-destructive">
                    {error}
                </p>
            )}
            <div className="flex items-center gap-2 px-2 pb-2">
                <PromptInputTools className="min-w-0 flex-1 gap-0.5">
                    <PromptInputActionMenu>
                        <PromptInputActionMenuTrigger aria-label={t('Add')} disabled={locked} className="size-7 rounded-full">
                            <Plus className="size-[18px]" />
                        </PromptInputActionMenuTrigger>
                        <PromptInputActionMenuContent
                            align="start"
                            side="top"
                            finalFocus={() => {
                                if (!mentionMenuSelected.current) return true;
                                mentionMenuSelected.current = false;
                                openPickerRef.current?.();
                                return false;
                            }}
                        >
                            <PromptInputActionMenuItem
                                onClick={() => {
                                    mentionMenuSelected.current = true;
                                }}
                            >
                                <AtSign className="size-4" />
                                {t('MentionResource')}
                                <DropdownMenuShortcut>@</DropdownMenuShortcut>
                            </PromptInputActionMenuItem>
                            <PromptInputActionMenuItem onClick={() => fileInput.current?.click()}>
                                <Paperclip className="size-4" />
                                {t('AddFiles')}
                            </PromptInputActionMenuItem>
                            <PromptInputActionMenuItem onClick={() => folderInput.current?.click()}>
                                <Folder className="size-4" />
                                {t('AddFolder')}
                            </PromptInputActionMenuItem>
                            <PromptInputActionMenuItem
                                disabled={targeting}
                                onClick={() => {
                                    attemptId.current = null;
                                    setReport(true);
                                    editorRef.current?.commands.focus();
                                }}
                            >
                                <FileText className="size-4" />
                                {t('ReportMode')}
                            </PromptInputActionMenuItem>
                        </PromptInputActionMenuContent>
                    </PromptInputActionMenu>
                    {!reportTarget?.visualMode && !missingTarget && !answerSource && writes.selector}
                </PromptInputTools>
                {toolbar?.(locked)}
                {busy && onQueue && entry.text.trim() && (
                    <Button
                        type="submit"
                        variant="secondary"
                        size="icon"
                        className="size-7 rounded-full"
                        aria-label={actions('Queue')}
                        title={actions(queueable ? 'Queue' : 'TextOnly')}
                        disabled={!queueable}
                    >
                        <ListPlus className="size-4" />
                    </Button>
                )}
                {upload.isPending ? (
                    <Button type="button" size="icon" className="size-7 rounded-full" variant="secondary" aria-label={t('Stop')} onClick={() => uploadController.current?.abort()}>
                        <Square className="size-4" />
                    </Button>
                ) : busy && onStop ? (
                    <Button type="button" size="icon" className="size-7 rounded-full" variant="secondary" aria-label={t('Stop')} onClick={onStop}>
                        <Square className="size-4" />
                    </Button>
                ) : (
                    <Button
                        type="submit"
                        size="icon"
                        className="size-7 rounded-full"
                        aria-label={t('Send')}
                        disabled={
                            missingTarget ||
                            conflicting ||
                            (targeting && !text.trim()) ||
                            handoffInvalid ||
                            invalidReferences ||
                            locked ||
                            writes.loading ||
                            !ready ||
                            (!text.trim() && !files.length && !references.length && !report && !sqlHandoffId)
                        }
                    >
                        {reading || submitting ? <Loader aria-hidden /> : <ArrowUp className="size-4" />}
                    </Button>
                )}
            </div>
        </form>
    );
}

// Keep the normal draft (including attachments, mentions and SQL handoff) in
// AgentComposer. A retry is text-only and can never fall through to normal send.
function EditWriteRequest({
    retry,
    disabled,
    onSend,
    children,
}: {
    retry: NonNullable<ReturnType<typeof useWorkWrites>['composer']['retry']>;
    disabled: boolean;
    onSend: (draft: ChatSubmission) => Promise<boolean | void>;
    children?: ReactNode;
}) {
    const t = useTranslations('WorkWrites.Trace');
    const chat = useTranslations('ChatComposer');
    const errorText = useTranslations('Api.Chat.Errors');
    const [text, setText] = useState(retry.text);
    const [sending, setSending] = useState(false);
    const [failed, setFailed] = useState(false);
    const lock = useRef(false);
    const attempt = useRef<string | null>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        input.current?.focus();
    }, []);
    const allowed = !disabled && retry.allowed && !!text.trim() && !sending;
    async function send() {
        if (!allowed || lock.current) return;
        lock.current = true;
        setSending(true);
        setFailed(false);
        attempt.current ??= crypto.randomUUID();
        try {
            const sent = await onSend({ id: attempt.current, text, files: [], outputIntent: 'answer', retryWriteRequestId: retry.requestId });
            if (sent !== false) retry.cancel();
        } catch {
            setFailed(true);
        } finally {
            lock.current = false;
            setSending(false);
        }
    }
    return (
        <form
            className="rounded-2xl border bg-background p-3 shadow-sm focus-within:border-ring dark:bg-muted"
            data-testid="agent-composer"
            onSubmit={event => {
                event.preventDefault();
                void send();
            }}
        >
            {children}
            <div className="flex items-center gap-2 pb-2 text-xs font-medium text-muted-foreground">
                <ShieldCheck aria-hidden className="size-4" />
                {t('once')}
            </div>
            <textarea
                ref={input}
                aria-label={t('edit')}
                className="field-sizing-content min-h-16 max-h-52 w-full resize-none bg-transparent text-sm leading-6 outline-none"
                value={text}
                disabled={sending}
                onChange={event => {
                    attempt.current = null;
                    setText(event.target.value);
                }}
                onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        if (!event.repeat) void send();
                    }
                }}
            />
            {!retry.allowed && !sending && (
                <p className="text-xs text-destructive" role="alert">
                    {errorText('WriteRetryUnavailable')}
                </p>
            )}
            {failed && (
                <p className="text-xs text-destructive" role="alert">
                    {chat('SendFailed')}
                </p>
            )}
            <div className="flex items-center justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={retry.cancel}>
                    {t('cancel')}
                </Button>
                <Button type="submit" size="icon" className="size-7 rounded-full" disabled={!allowed} aria-label={chat('Send')}>
                    {sending ? <Loader aria-hidden /> : <ArrowUp className="size-4" />}
                </Button>
            </div>
        </form>
    );
}
