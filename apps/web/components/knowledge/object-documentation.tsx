'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { objectKind, type ObjectDocument } from '@dory/shared/types/knowledge-object';
import { Download, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { MarkdownField, MarkdownViewer } from './markdown-field';
import { useChangeObject, type ObjectScope } from './object-client';

const leaveEvent = 'dory:before-object-change';
export function confirmObjectLeave() {
    return window.dispatchEvent(new Event(leaveEvent, { cancelable: true }));
}

function useLeaveProtection(dirty: boolean) {
    const m = useTranslations('Memory');
    useEffect(() => {
        if (!dirty) return;
        const current = window.location.href;
        const state = window.history.state;
        let accepted = false;
        const confirm = (event: Event) => {
            if (accepted || event.defaultPrevented) return;
            if (!window.confirm(m('discard'))) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            accepted = true;
            window.setTimeout(() => {
                accepted = false;
            }, 0);
        };
        const protect = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
        };
        const traverse = (event: PopStateEvent) => {
            if (current === window.location.href) return;
            if (!confirmObjectLeave()) {
                event.stopImmediatePropagation();
                // A browser traversal has already changed the address. Restore the editor's history entry.
                window.history.pushState(state, '', current);
            }
        };
        const follow = (event: MouseEvent) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
            if (link instanceof HTMLAnchorElement && link.target !== '_blank' && !link.hasAttribute('download') && link.href !== current) confirm(event);
        };
        window.addEventListener(leaveEvent, confirm);
        window.addEventListener('beforeunload', protect);
        window.addEventListener('popstate', traverse, true);
        document.addEventListener('click', follow, true);
        return () => {
            window.removeEventListener(leaveEvent, confirm);
            window.removeEventListener('beforeunload', protect);
            window.removeEventListener('popstate', traverse, true);
            document.removeEventListener('click', follow, true);
        };
    }, [dirty, m]);
}

function download(doc: ObjectDocument) {
    const url = URL.createObjectURL(new Blob([doc.contentText], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = (doc.target.table || doc.target.schema || doc.target.database || 'connection') + '.md';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Props = ObjectScope & { document: ObjectDocument | null; previousDocument?: ObjectDocument | null; canWrite: boolean; initialEdit?: boolean };
export function ObjectDocumentation({ target, knowledgeModelId, document: doc, previousDocument, canWrite, initialEdit }: Props) {
    const t = useTranslations('KnowledgeObjects');
    const labels = useTranslations('ObjectDetail');
    const common = useTranslations('Common');
    const m = useTranslations('Memory');
    const kind = objectKind(target);
    const change = useChangeObject({ target, knowledgeModelId });
    const [skip, setSkip] = useState(false);
    const [preview, setPreview] = useState(false);
    const begin = () => ({ text: doc?.contentText ?? '', original: doc?.contentText ?? '', revision: doc?.revision ?? null });
    const [draft, setDraft] = useState(() => (initialEdit && canWrite && !previousDocument ? begin() : null));
    const dirty = !!draft && draft.text !== draft.original;
    useLeaveProtection(dirty);
    const edit = canWrite && draft;
    const done = () => {
        setDraft(null);
        setPreview(false);
        toast.success(t('documentSaved'));
    };
    const save = () => {
        if (edit && dirty && edit.text.trim() && !change.isPending) change.mutate({ type: 'document', text: edit.text, expectedRevision: edit.revision }, { onSuccess: done });
    };
    const skipPrevious = () => {
        setSkip(true);
        if (initialEdit) setDraft(begin());
    };
    return (
        <section className="min-w-0 space-y-3" data-testid="object-document">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{labels(`doc.${kind}`)}</h3>
                {!edit && (
                    <div className="flex flex-wrap items-center gap-1">
                        {doc && (
                            <Button variant="ghost" size="icon-sm" aria-label={labels('export')} onClick={() => download(doc)}>
                                <Download />
                            </Button>
                        )}
                        {canWrite && doc && (
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={labels('deleteDocument')}
                                disabled={change.isPending}
                                onClick={() => {
                                    if (window.confirm(labels('confirmDelete')))
                                        change.mutate({ type: 'deleteDocument', document: doc }, { onSuccess: () => toast.success(labels('deleted')) });
                                }}
                            >
                                <Trash2 />
                            </Button>
                        )}
                        {canWrite && (!previousDocument || skip || doc) && (
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                    change.reset();
                                    setDraft(begin());
                                    setPreview(false);
                                }}
                            >
                                {doc ? <Pencil /> : <Plus />}
                                {t(doc ? 'editDocument' : 'newDocument')}
                            </Button>
                        )}
                    </div>
                )}
            </div>
            {edit ? (
                <div
                    className="space-y-3"
                    onKeyDown={e => {
                        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            save();
                        }
                    }}
                >
                    {preview ? (
                        <MarkdownViewer>{edit.text}</MarkdownViewer>
                    ) : (
                        <MarkdownField
                            aria-label={labels(`doc.${kind}`)}
                            value={edit.text}
                            onChange={e => setDraft({ ...edit, text: e.target.value })}
                            disabled={change.isPending}
                            maxLength={120000}
                            placeholder={labels(`hint.${kind}`)}
                            className="min-h-60 w-full resize-y font-mono text-sm"
                        />
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="outline" onClick={() => setPreview(!preview)}>
                            {preview ? common('edit') : m('preview')}
                        </Button>
                        <span className="mr-auto text-xs text-muted-foreground">{labels('shared')}</span>
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={change.isPending}
                            onClick={() => {
                                if (!dirty || confirmObjectLeave()) {
                                    setDraft(null);
                                    setPreview(false);
                                    change.reset();
                                }
                            }}
                        >
                            {common('cancel')}
                        </Button>
                        <Button size="sm" onClick={save} disabled={!dirty || !edit.text.trim() || change.isPending}>
                            {common('save')}
                        </Button>
                    </div>
                </div>
            ) : doc ? (
                <div className="min-w-0 break-words">
                    <MarkdownViewer>{doc.contentText}</MarkdownViewer>
                </div>
            ) : previousDocument && canWrite && !skip ? (
                <div className="space-y-3 rounded-md border p-3">
                    <p className="text-muted-foreground">{labels('original', { version: previousDocument.revision })}</p>
                    <div className="max-h-72 overflow-auto break-words">
                        <MarkdownViewer>{previousDocument.contentText}</MarkdownViewer>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={change.isPending} onClick={() => change.mutate({ type: 'relink', document: previousDocument }, { onSuccess: done })}>
                            {labels('relink')}
                        </Button>
                        <Button variant="outline" size="sm" disabled={change.isPending} onClick={skipPrevious}>
                            {labels('skip')}
                        </Button>
                    </div>
                </div>
            ) : (
                <p className="text-muted-foreground">{canWrite ? labels(`hint.${kind}`) : t('noDocument')}</p>
            )}
            {change.isError && (
                <p role="alert" className="text-destructive">
                    {m('changed')}
                </p>
            )}
        </section>
    );
}
