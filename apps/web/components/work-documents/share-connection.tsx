'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ExternalLink } from 'lucide-react';
import { isDesktopRuntime } from '@dory/shared/runtime';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { shareConnectionRequest, type Attempt, type Change, type ConnectionStatus } from '@/lib/work-documents/share-connection';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

export function useShareConnection() {
    const { data: access } = useCurrentOrganizationAccess();
    return useQuery({
        queryKey: ['report-share-connection', access?.organizationId, access?.userId],
        enabled: isDesktopRuntime() && !!access,
        queryFn: async () => {
            const status = await shareConnectionRequest<ConnectionStatus>();
            if (status.userId !== access?.userId || status.organizationId !== access.organizationId) throw new Error('RECONNECT');
            return status;
        },
        meta: { silentError: true },
        retry: false,
        refetchInterval: query => (query.state.data?.pending ? 15_000 : false),
    });
}

const errors = ['INVALID_SERVICE', 'INCOMPATIBLE', 'DENIED', 'EXPIRED', 'WRONG_ACCOUNT', 'RECONNECT'];
async function openAuthorization(url: string) {
    if (window.authBridge?.openExternal) return window.authBridge.openExternal(url);
    window.open(url, '_blank', 'noopener,noreferrer');
}

export function ShareConnection({ settings = false }: { settings?: boolean }) {
    const t = useTranslations('ShareConnection');
    const query = useShareConnection();
    const cache = useQueryClient();
    const [expanded, setExpanded] = useState(settings);
    const [custom, setCustom] = useState(false);
    const [origin, setOrigin] = useState('');
    const [attempt, setAttempt] = useState<Attempt | null>(null);
    const refresh = () => Promise.all([cache.invalidateQueries({ queryKey: ['report-share-connection'] }), cache.invalidateQueries({ queryKey: ['report-snapshots'] })]);
    const update = useMutation({
        mutationFn: async (input: Change) => {
            if (input.action === 'start') {
                const auth = await shareConnectionRequest<Attempt>(input);
                await openAuthorization(auth.url);
                setAttempt(auth);
            } else {
                await shareConnectionRequest(input);
                setAttempt(null);
                await refresh();
            }
        },
    });
    const poll = useQuery({
        queryKey: ['share-authorization', query.data?.organizationId, query.data?.userId, attempt?.id],
        enabled: !!attempt,
        retry: false,
        meta: { silentError: true },
        refetchInterval: q => (q.state.status === 'error' || q.state.data === 'connected' ? false : 2500),
        refetchIntervalInBackground: true,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        queryFn: async () => {
            if (!attempt) return null;
            const result = await shareConnectionRequest<{ status: 'pending' | 'connected' }>({ action: 'poll', id: attempt.id });
            if (result.status === 'connected') await refresh();
            return result.status;
        },
    });
    if (!isDesktopRuntime()) return null;
    const data = query.data;
    const waiting = attempt && !poll.isError && poll.data !== 'connected';
    const error = update.error ?? poll.error ?? query.error;
    const target = data?.target;
    const disabled = update.isPending || !!waiting;
    const showControls = expanded || !target;
    return (
        <section aria-label={t('Title')} className="min-w-0 space-y-3 text-sm">
            {target && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 break-words">
                        <div className="font-medium">{target.label}</div>
                        <div className="text-muted-foreground">{target.origin}</div>
                    </div>
                    {!settings && (
                        <Button size="sm" type="button" variant="outline" disabled={!!waiting} onClick={() => setExpanded(!expanded)}>
                            {t('Manage')}
                        </Button>
                    )}
                </div>
            )}
            {!!data?.pending && (
                <p role="status" className="text-muted-foreground">
                    {t('Pending', { count: data.pending })}
                </p>
            )}
            {error && (
                <p role="alert" className="text-destructive">
                    {t(errors.includes(error.message) ? error.message : 'UNAVAILABLE')}
                </p>
            )}
            {query.isError && (
                <Button size="sm" type="button" variant="outline" onClick={() => void query.refetch()}>
                    {t('Retry')}
                </Button>
            )}
            {showControls && data && (
                <>
                    <p className="text-muted-foreground">{t('Hint')}</p>
                    {!!data.bindings.length && (
                        <ul className="divide-y rounded-md border px-3">
                            {data.bindings.map(row => (
                                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                                    <div className="min-w-0 space-y-1 break-words">
                                        <p>{row.label}</p>
                                        <p className="text-xs text-muted-foreground">
                                            {row.origin} · {row.needsAuth ? t('RECONNECT') : row.active ? t('Active') : t('Connected')}
                                        </p>
                                        {row.pending > 0 && <p className="text-xs">{t('Pending', { count: row.pending })}</p>}
                                    </div>
                                    <div className="flex flex-wrap gap-1">
                                        {!row.active && !row.needsAuth && (
                                            <Button
                                                size="sm"
                                                type="button"
                                                variant="outline"
                                                disabled={disabled}
                                                onClick={() => update.mutate({ action: 'activate', bindingId: row.id })}
                                            >
                                                {t('Use')}
                                            </Button>
                                        )}
                                        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => update.mutate({ action: 'start', bindingId: row.id })}>
                                            {t('Reconnect')}
                                        </Button>
                                        {row.expiresAt && (
                                            <Button
                                                size="sm"
                                                type="button"
                                                variant="ghost"
                                                disabled={disabled}
                                                onClick={() => update.mutate({ action: 'disconnect', bindingId: row.id })}
                                            >
                                                {t('Disconnect')}
                                            </Button>
                                        )}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                    {waiting && attempt ? (
                        <div role="status" className="space-y-2 rounded-md border p-3">
                            <p>{t('Code')}</p>
                            <p className="select-all font-mono text-xl font-medium tracking-widest">{attempt.code}</p>
                            <div className="flex flex-wrap gap-2">
                                <Button variant="outline" size="sm" type="button" onClick={() => void openAuthorization(attempt.url)}>
                                    {t('Open')}
                                    <ExternalLink />
                                </Button>
                                <Button variant="ghost" size="sm" type="button" disabled={update.isPending} onClick={() => update.mutate({ action: 'cancel', id: attempt.id })}>
                                    {t('Cancel')}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex flex-wrap items-center gap-2">
                            <Select value={custom ? 'custom' : 'cloud'} onValueChange={value => setCustom(value === 'custom')} disabled={disabled}>
                                <SelectTrigger aria-label={t('Title')} className="max-w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="cloud">Dory Cloud</SelectItem>
                                    <SelectItem value="custom">{t('Custom')}</SelectItem>
                                </SelectContent>
                            </Select>
                            {custom ? (
                                <Input
                                    className="min-w-40 flex-1"
                                    type="url"
                                    aria-label={t('ServiceUrl')}
                                    placeholder="https://dory.example.com"
                                    value={origin}
                                    disabled={disabled}
                                    onChange={event => setOrigin(event.target.value)}
                                />
                            ) : (
                                <span className="break-all text-xs text-muted-foreground">{data.cloudOrigin ?? t('INVALID_SERVICE')}</span>
                            )}
                            <Button
                                size="sm"
                                type="button"
                                variant="outline"
                                disabled={disabled || (custom ? !origin.trim() : !data.cloudOrigin)}
                                onClick={() => update.mutate({ action: 'start', origin: custom ? origin.trim() : undefined })}
                            >
                                {t('Connect')}
                                <ExternalLink />
                            </Button>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}
