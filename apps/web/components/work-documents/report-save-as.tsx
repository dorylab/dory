'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { newTokenId } from '@dory/shared/id';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CopyPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { authFetch } from '@/lib/client/auth-fetch';

type Props = {
    document: WorkDocumentView;
    disabled?: boolean;
    chatId?: string | null;
    onSaved?: (copy: WorkDocumentView) => void;
};

export function ReportSaveAsButton({ document, disabled, chatId, onSaved }: Props) {
    const t = useTranslations('ReportSaveAs');
    const enabled = useWorkReportStage('P1');
    const layoutT = useTranslations('ReportLayouts');
    const { organization } = useParams<{ organization: string }>();
    const permissions = useOrganizationPermissions();
    const router = useRouter();
    const client = useQueryClient();
    const [draft, setDraft] = useState<{ requestId: string; id: string; revision: number; chatId?: string | null; title: string } | null>(null);
    const copy = useMutation({
        mutationFn: async (input: NonNullable<typeof draft>) => {
            const response = await authFetch(`/api/work-documents/${encodeURIComponent(input.id)}/save-as`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ revision: input.revision, title: input.title.trim(), chatId: input.chatId ?? undefined, requestId: input.requestId }),
            });
            if (!response.ok) throw new Error(String(response.status));
            const data: { document: WorkDocumentView } = await response.json();
            return data.document;
        },
        onSuccess: () => {
            void client.invalidateQueries({ queryKey: ['work-documents', organization] });
            void client.invalidateQueries({ queryKey: ['data-agent', organization] });
        },
    });
    if (!enabled || !permissions?.report?.read || !permissions.report.write || (chatId && (!permissions.work?.read || !permissions.work.write))) return null;
    const open = draft && draft.id === document.id && draft.revision === document.revision && draft.chatId === chatId;
    const unavailable = disabled || Boolean(document.archivedAt) || document.status !== 'ready' || copy.isPending;
    return (
        <Dialog
            open={Boolean(open)}
            onOpenChange={show => {
                if (copy.isPending) return;
                copy.reset();
                if (!show) return setDraft(null);
                const title = t('CopyTitle', { title: document.title.slice(0, 160 - t('CopyTitle', { title: '' }).length) });
                setDraft({ requestId: newTokenId(), id: document.id, revision: document.revision, title, chatId });
            }}
        >
            <DialogTrigger render={<Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" disabled={unavailable} />}>
                <CopyPlus />
                {t('Action')}
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t('Action')}</DialogTitle>
                    <DialogDescription>
                        {t('Description', { version: document.version ?? document.revision })}
                        {!document.content.layouts?.unified && (
                            <>
                                {' '}
                                · {layoutT('default')} · {layoutT(document.content.layouts?.defaultLayout ?? 'document')}
                            </>
                        )}
                    </DialogDescription>
                </DialogHeader>
                {open && draft && (
                    <form
                        className="space-y-4"
                        onSubmit={event => {
                            event.preventDefault();
                            if (unavailable || !draft.title.trim()) return;
                            copy.mutate(draft, {
                                onSuccess: saved => {
                                    setDraft(null);
                                    if (onSaved) onSaved(saved);
                                    else router.push(`/${organization}/reports/${saved.id}`);
                                },
                            });
                        }}
                    >
                        <label className="block space-y-2 text-sm font-medium">
                            <span>{t('Name')}</span>
                            <Input
                                autoFocus
                                required
                                maxLength={160}
                                value={draft.title}
                                disabled={copy.isPending}
                                onFocus={event => event.target.select()}
                                onChange={event => setDraft({ ...draft, title: event.target.value })}
                            />
                        </label>
                        {copy.isError && (
                            <p role="alert" className="text-destructive text-sm">
                                {t(copy.error.message === '403' ? 'Denied' : copy.error.message === '409' ? 'Incomplete' : 'Failed')}
                            </p>
                        )}
                        <DialogFooter>
                            <Button type="button" variant="outline" disabled={copy.isPending} onClick={() => setDraft(null)}>
                                {t('Cancel')}
                            </Button>
                            <Button type="submit" disabled={unavailable || !draft.title.trim()}>
                                {copy.isPending ? t('Saving') : t('Save')}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
