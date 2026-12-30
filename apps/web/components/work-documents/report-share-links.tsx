'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, LoaderCircle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { authFetch } from '@/lib/client/auth-fetch';
import { WorkRequestError } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { ShareConnection } from './share-connection';
import { useWorkReportStage } from './work-report-rollout';

const sent = '/api/report-sharing/sent';
type Action = 'download' | 'ask';
type Entry = {
    id: string;
    title: string;
    kind: 'member' | 'link';
    email?: string;
    origin?: string;
    expiresAt: string;
    grantRevision?: number;
    actions?: Action[];
    queued?: boolean;
    status: 'unknown' | 'active' | 'uploading' | 'revoking' | 'reconnect' | 'revoked' | 'expired' | 'restricted';
};

export async function shareRequest<T>(endpoint: string, method: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await authFetch(endpoint, {
        method,
        cache: 'no-store',
        signal,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new WorkRequestError('Share unavailable.', response.status);
    return response.json();
}

export function ShareError({ error }: { error: Error }) {
    const t = useTranslations('ReportShare');
    const status = error instanceof WorkRequestError ? error.status : 0;
    return (
        <p className="text-sm text-destructive" role="alert">
            {t(
                status === 401
                    ? 'reconnect'
                    : status === 403
                      ? 'denied'
                      : status === 413
                        ? 'large'
                        : status === 409
                          ? 'changed'
                          : status === 422
                            ? 'incomplete'
                            : status === 410
                              ? 'expired'
                              : 'failed',
            )}
        </p>
    );
}

export function LinkResult({ path }: { path: string }) {
    const p = useTranslations('ReportPublish');
    const [copied, setCopied] = useState(false);
    const url = new URL(path, window.location.origin).href;
    return (
        <div className="flex min-w-0 gap-2">
            <Input aria-label={p('result')} data-testid="report-share-url" value={url} readOnly onFocus={e => e.target.select()} className="min-w-0 flex-1" />
            <Button
                size="sm"
                type="button"
                onClick={async () => {
                    try {
                        await navigator.clipboard.writeText(url);
                        setCopied(true);
                    } catch {
                        toast.error(p('copyManual'));
                    }
                }}
            >
                {copied ? <Check /> : <Copy />}
                {p(copied ? 'copied' : 'copy')}
            </Button>
        </div>
    );
}

function LinkPermissions({ entry, disabled, update }: { entry: Entry; disabled: boolean; update: (actions: Action[]) => void }) {
    const g = useTranslations('ReportGrant');
    const [actions, setActions] = useState<Action[]>(entry.actions ?? []);
    const exportAllowed = useCurrentOrganizationAccess().data?.permissions.exports.run;
    const choices: Action[] = entry.kind === 'member' ? ['ask', 'download'] : ['download'];
    return (
        <div className="grid gap-2">
            {choices.map(id => (
                <label key={id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                        checked={actions.includes(id)}
                        disabled={disabled || (id === 'download' && !exportAllowed && !actions.includes(id))}
                        onCheckedChange={value => setActions(current => (value === true ? [...current, id] : current.filter(item => item !== id)))}
                    />
                    {g(id)}
                </label>
            ))}
            <p className="text-xs text-muted-foreground">{g('effective')}</p>
            <Button
                className="justify-self-start"
                size="sm"
                variant="outline"
                disabled={disabled || choices.every(id => actions.includes(id) === entry.actions?.includes(id))}
                onClick={() => update(actions)}
            >
                {g('rights')}
            </Button>
        </div>
    );
}

function LinkRow({ entry }: { entry: Entry }) {
    const t = useTranslations('ReportShare');
    const p = useTranslations('ReportPublish');
    const locale = useLocale();
    const client = useQueryClient();
    const enabled = useWorkReportStage('P4');
    const g = useTranslations('ReportGrant');
    const canCopy = enabled && entry.status === 'active' && !!entry.grantRevision;
    const canRevoke = !entry.queued && !['revoking', 'revoked', 'expired'].includes(entry.status);
    const action = useMutation({
        gcTime: 0,
        retry: false,
        networkMode: 'always',
        meta: { silentError: true },
        mutationFn: async (kind: 'copy' | 'revoke' | 'rotate' | Action[]) => {
            const body = Array.isArray(kind)
                ? { action: 'rights', grantRevision: entry.grantRevision, actions: kind }
                : kind === 'rotate'
                  ? { action: kind, grantRevision: entry.grantRevision }
                  : kind === 'copy'
                    ? { action: kind }
                    : undefined;
            const result = await shareRequest<{ path?: string }>(sent + '/' + encodeURIComponent(entry.id), kind === 'revoke' ? 'DELETE' : 'PATCH', body);
            if (Array.isArray(kind)) toast.success(g('saved'));
            return { ...result, revision: (entry.grantRevision ?? 0) + (kind === 'rotate' ? 1 : 0) };
        },
        onSettled: async () => {
            await client.invalidateQueries({ queryKey: ['report-snapshots'] });
            if (isDesktopRuntime()) void client.invalidateQueries({ queryKey: ['report-share-connection'] });
        },
    });
    return (
        <li className="min-w-0 space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 basis-44 space-y-1">
                    <h3 className="truncate text-sm font-medium" title={entry.title}>
                        {entry.title}
                    </h3>
                    <div className="break-words text-xs text-muted-foreground">
                        {entry.email || p(entry.kind)} · {new Date(entry.expiresAt).toLocaleDateString(locale)}
                    </div>
                    {entry.origin && <div className="break-all text-xs text-muted-foreground">{entry.origin}</div>}
                </div>
                {canCopy && (
                    <Button type="button" size="sm" variant="outline" disabled={action.isPending} onClick={() => action.mutate('copy')}>
                        {t('getLink')}
                    </Button>
                )}
                {canRevoke && (
                    <Button type="button" size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate('revoke')}>
                        {p('revoke')}
                    </Button>
                )}
            </div>
            {entry.status !== 'active' && (
                <p className="text-xs text-muted-foreground" role="status">
                    {t(entry.status)}
                </p>
            )}
            {canCopy && (
                <details className="rounded-md border p-2">
                    <summary className="cursor-pointer text-xs">{g('manage')}</summary>
                    <div className="mt-3 grid gap-3">
                        <LinkPermissions key={entry.grantRevision} entry={entry} disabled={action.isPending} update={value => action.mutate(value)} />
                        <Button
                            size="sm"
                            className="h-auto justify-self-start whitespace-normal"
                            variant="secondary"
                            disabled={action.isPending}
                            onClick={() => action.mutate('rotate')}
                        >
                            {g('rotate')}
                        </Button>
                    </div>
                </details>
            )}
            {canCopy && entry.grantRevision === action.data?.revision && action.data?.path && <LinkResult key={action.data.path} path={action.data.path} />}
            {action.error && <ShareError error={action.error} />}
        </li>
    );
}

export function ShareLinks({ endpoint = sent }: { endpoint?: string }) {
    const p = useTranslations('ReportPublish');
    const t = useTranslations('ReportShare');
    const { data: access } = useCurrentOrganizationAccess();
    const list = useQuery({
        queryKey: ['report-snapshots', access?.organizationId, access?.userId, endpoint],
        enabled: !!access,
        networkMode: 'always',
        retry: false,
        gcTime: 0,
        meta: { silentError: true },
        queryFn: ({ signal }) => shareRequest<{ shares: Entry[] }>(endpoint, 'GET', undefined, signal),
        refetchInterval: q => (q.state.data?.shares.some(item => item.status === 'revoking') ? 5000 : 30000),
    });
    if (list.error) return <ShareError error={list.error} />;
    if (!list.data) return <LoaderCircle className="size-4 animate-spin" />;
    return (
        <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t('revokeHint')}</p>
            {list.data.shares.some(item => item.status === 'uploading' || item.status === 'unknown') && (
                <Button type="button" size="sm" className="mt-2" variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>
                    {t('checkStatus')}
                </Button>
            )}
            {!list.data.shares.length ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{p('none')}</p>
            ) : (
                <ul className="divide-y">
                    {list.data.shares.map(entry => (
                        <LinkRow key={entry.id} entry={entry} />
                    ))}
                </ul>
            )}
        </div>
    );
}

export function SentReportShares() {
    const [open, setOpen] = useState(false);
    const t = useTranslations('ReportShare');
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button variant="outline" size="sm">
                    <Link2 />
                    {t('sent')}
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{t('sent')}</DialogTitle>
                    <DialogDescription>{t('manageHint')}</DialogDescription>
                </DialogHeader>
                {isDesktopRuntime() && <ShareConnection />}
                {open && <ShareLinks />}
            </DialogContent>
        </Dialog>
    );
}
