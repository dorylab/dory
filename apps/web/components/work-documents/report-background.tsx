'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { ReportBackgroundAction, ReportBackgroundBridge } from '@dory/shared/types/report-background';
import type { AutomationView } from '@dory/shared/types/report-automation';
import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { workRequest } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Switch } from '@/registry/new-york-v4/ui/switch';

declare global {
    interface Window {
        reportBackground?: ReportBackgroundBridge;
    }
}

const queryKey = ['desktop', 'report-background'] as const;
async function request(action: ReportBackgroundAction) {
    if (!window.reportBackground) throw Error('Report background bridge unavailable');
    return window.reportBackground(action);
}

export function ReportBackground({ schedules }: { schedules?: AutomationView } = {}) {
    const automation = useTranslations('ReportAutomation');
    const viewer = useCurrentOrganizationAccess();
    const organizationId = useOrganizationId();
    const t = useTranslations('ReportBackground');
    const desktop = isDesktopRuntime();
    const client = useQueryClient();
    // The schedule dialog already has authorized jobs. Settings requests the same view for this user only.
    const tasks = useQuery({
        queryKey: ['report-automation', organizationId, 'background', viewer.data?.userId],
        queryFn: ({ signal }) => workRequest<AutomationView>('/api/report-automation', undefined, signal),
        enabled: desktop && !schedules && !!viewer.data?.permissions.report?.read && !viewer.isError,
        refetchInterval: 30_000,
        retry: false,
        gcTime: 0,
        meta: { silentError: true },
    });
    const schedule = schedules ?? (!viewer.isError && viewer.data?.permissions.report?.read && !tasks.isError ? tasks.data : undefined);
    const off = schedule?.enabled === false;
    const state = useQuery({
        queryKey,
        queryFn: () => request('status'),
        enabled: desktop,
        meta: { silentError: true },
        refetchOnWindowFocus: 'always',
        refetchInterval: 30_000,
        retry: false,
    });
    const change = useMutation({
        mutationFn: request,
        meta: { silentError: true },
        onMutate: () => client.cancelQueries({ queryKey }),
        onSuccess: value => client.setQueryData(queryKey, value),
        onError: () => void state.refetch(),
    });
    if (!desktop) return <p className="text-xs text-muted-foreground">{t('Server')}</p>;
    const service = state.data;
    const login = service?.loginStatus;
    const action = !service || service.mode === 'disabled' ? 'enable' : service.running ? 'pause' : 'resume';
    return (
        <section className="space-y-2 rounded-lg border p-3 text-xs" aria-label={t('Title')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">{t('Title')}</h3>
                {service && !state.isError && (
                    <span role="status" className="text-muted-foreground">
                        {t(service.running ? (off ? 'Stopped' : 'Running') : service.mode === 'paused' ? 'Paused' : service.mode === 'disabled' ? 'Disabled' : 'Stopped')}
                    </span>
                )}
            </div>
            <p className="text-muted-foreground">{off ? automation('off') : t(service?.running ? 'RunningHint' : 'Hint')}</p>
            {!schedules && schedule && (
                <details>
                    <summary className="cursor-pointer">{t('Tasks', { count: schedule.jobs.length })}</summary>
                    <ul className="mt-2 max-h-44 divide-y overflow-auto">
                        {schedule.jobs.map(job => (
                            <li key={job.id} className="flex flex-wrap items-center justify-between gap-1 py-2">
                                <span className="min-w-0 break-words">
                                    {job.name} · {job.channel ? automation(job.channel) : automation('refresh')}
                                </span>
                                <span className="text-muted-foreground">
                                    {off ? '—' : job.state === 'active' ? automation('next') + ' ' + new Date(job.nextAt).toLocaleString() : automation(job.state)}
                                </span>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
            {!schedules && tasks.isError && <p role="alert">{automation('error')}</p>}
            {state.isError || !service ? (
                state.isLoading ? (
                    <p role="status">{t('Loading')}</p>
                ) : (
                    <p role="alert">{t('Unavailable')}</p>
                )
            ) : (
                <>
                    {service.running && !off && (
                        <div>
                            <label className="flex items-center gap-2">
                                <Switch
                                    aria-label={t('Login')}
                                    checked={service.login}
                                    disabled={change.isPending || login === 'unavailable' || login === 'external'}
                                    onCheckedChange={checked => change.mutate(checked ? 'login-on' : 'login-off')}
                                />
                                {t('Login')}
                            </label>
                            {login && login !== 'on' && login !== 'off' && <p className="mt-1 text-muted-foreground">{t(login)}</p>}
                        </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7"
                            disabled={change.isPending || (off && action !== 'pause')}
                            onClick={() => change.mutate(action)}
                        >
                            {t(action)}
                        </Button>
                        {service.mode !== 'disabled' && (
                            <Button type="button" size="sm" variant="ghost" className="h-7" disabled={change.isPending} onClick={() => change.mutate('disable')}>
                                {t('Disable')}
                            </Button>
                        )}
                    </div>
                    {change.isError && (
                        <p className="text-destructive" role="alert">
                            {t('Failed')}
                        </p>
                    )}
                </>
            )}
        </section>
    );
}
