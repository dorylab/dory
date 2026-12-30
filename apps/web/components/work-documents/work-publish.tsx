'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Share2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { authFetch } from '@/lib/client/auth-fetch';
import { SharedText } from './shared-code';
import { useCurrentOrganizationAccess, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';

type Preview = {
    entries: Array<{ id: string; role: 'user' | 'assistant' | 'result'; text: string }>;
    shares: Array<{ id: string; title: string; email: string | null }>;
};

export function WorkPublishButton({ chatId, disabled }: { chatId: string; disabled?: boolean }) {
    const permissions = useOrganizationPermissions();
    const [open, setOpen] = useState(false);
    const t = useTranslations('ReportGrant');
    if (!permissions?.work?.read || !permissions.work.write || !permissions.exports?.run) return null;
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
                render={<Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" title={t('workShare')} aria-label={t('workShare')} disabled={disabled} />}
            >
                <Share2 />
            </DialogTrigger>
            {open && <WorkPublication key={chatId} chatId={chatId} />}
        </Dialog>
    );
}

function WorkPublication({ chatId }: { chatId: string }) {
    const sharing = useWorkReportStage('P4');
    const t = useTranslations('ReportGrant');
    const p = useTranslations('ReportPublish');
    const { organization } = useParams<{ organization: string }>();
    const client = useQueryClient();
    const viewer = useCurrentOrganizationAccess().data?.userId;
    const queryKey = ['work-shares', organization, viewer, chatId];
    const path = '/api/work-shares/' + encodeURIComponent(chatId);
    const [selected, setSelected] = useState<string[]>([]);
    const [title, setTitle] = useState('');
    const [email, setEmail] = useState('');
    const [target, setTarget] = useState('member');
    const [ask, setAsk] = useState(false);
    const list = useQuery({
        queryKey,
        gcTime: 0,
        retry: false,
        enabled: Boolean(viewer),
        queryFn: async ({ signal }) => {
            const response = await authFetch(path, { signal });
            if (!response.ok) throw new Error();
            return (await response.json()) as Preview;
        },
    });
    const change = useMutation({
        gcTime: 0,
        mutationFn: async (shareId?: string) => {
            const response = await authFetch(path, {
                method: shareId ? 'DELETE' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(shareId ? { shareId } : { title, ask, kind: target, email: target === 'member' ? email : undefined, entryIds: selected }),
            });
            if (!response.ok) throw new Error();
            if (shareId) return null;
            const data: { id: string } = await response.json();
            return new URL(`/${organization}/reports/shared/${data.id}`, window.location.origin).href;
        },
        onSuccess: () => client.invalidateQueries({ queryKey }),
    });
    return (
        <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
                <DialogTitle>{t('workShare')}</DialogTitle>
                <DialogDescription>{t('workDescription')}</DialogDescription>
            </DialogHeader>
            {sharing && (
                <form
                    className="grid gap-3"
                    onSubmit={event => {
                        event.preventDefault();
                        if (!change.isPending) change.mutate(undefined);
                    }}
                >
                    <Input required maxLength={160} placeholder={p('title')} aria-label={p('title')} value={title} onChange={e => setTitle(e.target.value)} />
                    <div className="flex flex-wrap gap-2">
                        <Select value={target} onValueChange={value => value !== null && setTarget(value)}>
                            <SelectTrigger aria-label={p('audience')}>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="member">{p('member')}</SelectItem>
                                <SelectItem value="organization">{p('organization')}</SelectItem>
                            </SelectContent>
                        </Select>
                        {target === 'member' && (
                            <Input
                                required
                                type="email"
                                value={email}
                                className="min-w-40 flex-1"
                                onChange={e => setEmail(e.target.value)}
                                placeholder={p('email')}
                                aria-label={p('email')}
                            />
                        )}
                    </div>
                    <div className="grid max-h-64 gap-3 overflow-y-auto">
                        {list.data?.entries.map(entry => (
                            <div key={entry.id} className="flex items-start gap-2 text-sm">
                                <Checkbox
                                    className="mt-1"
                                    id={'work-share-' + entry.id}
                                    aria-label={t(entry.role) + ' · ' + entry.text.slice(0, 80)}
                                    checked={selected.includes(entry.id)}
                                    onCheckedChange={checked => setSelected(old => (checked === true ? [...old, entry.id] : old.filter(id => id !== entry.id)))}
                                />
                                <div className="min-w-0">
                                    <label className="block cursor-pointer text-xs font-medium" htmlFor={'work-share-' + entry.id}>
                                        {t(entry.role)}
                                    </label>
                                    <SharedText text={entry.text} />
                                </div>
                            </div>
                        ))}
                        {list.data?.entries.length === 0 && <p className="text-sm text-muted-foreground">{t('noEntries')}</p>}
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={ask} onCheckedChange={v => setAsk(v === true)} />
                        {t('ask')}
                    </label>
                    <Button type="submit" className="justify-self-end" disabled={!title.trim() || !selected.length || change.isPending}>
                        {t('grantAccess')}
                    </Button>
                    {change.data && <Input readOnly value={change.data} aria-label={p('result')} onFocus={event => event.target.select()} />}
                    {(change.isError || list.isError) && (
                        <p role="alert" className="text-destructive text-sm">
                            {p('failed')}
                        </p>
                    )}
                </form>
            )}
            {list.data?.shares.map(item => (
                <div className="flex items-center justify-between gap-3 text-sm" key={item.id}>
                    <span>
                        {item.title} · {item.email ?? p('organization')}
                    </span>
                    <Button type="button" size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate(item.id)}>
                        {p('revoke')}
                    </Button>
                </div>
            ))}
        </DialogContent>
    );
}
