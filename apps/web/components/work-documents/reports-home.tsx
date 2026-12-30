'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { TriangleAlert } from 'lucide-react';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';

import { countUnread, getInboxEntries } from '@/lib/work-documents/report-inbox';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';

import { needsAttention, ScheduleList, useReportSchedules } from './report-automation';
import { SentReportShares } from './report-share-links';
import { ReportInbox } from './report-inbox';
import { ReportMetricsButton } from './report-metrics';
import { useReportNavigation } from './report-navigation';
import { SharedReportList } from './shared-library';
import { PersonalReportList } from './work-library';

const tabClass =
    'flex-none rounded-none px-0 text-foreground/65 data-active:text-primary data-active:after:bg-primary group-data-horizontal/tabs:after:bottom-0 focus-visible:ring-inset';

export function ReportsHome({ shared = false }: { shared?: boolean }) {
    const { active, select, selectView, state, setState } = useReportNavigation(shared);
    const access = useCurrentOrganizationAccess();
    const t = useTranslations('WorkDocuments');
    const library = useTranslations('ReportData');
    const automation = useTranslations('ReportAutomation');
    const grant = useTranslations('ReportGrant');
    const schedules = useReportSchedules(active === 'automation');
    const userId = access.data?.userId;
    const data = schedules.isError ? undefined : schedules.data;
    const entries = useMemo(() => (data ? getInboxEntries(data.jobs) : []), [data]);
    if (access.isError || !access.data?.permissions.report?.read || !userId) return null;

    const unread = countUnread(entries);
    const alerts = data?.jobs.filter(needsAttention).length ?? 0;
    const unreadLabel = unread ? library('inbox') + ' ' + unread : undefined;
    const alertLabel = alerts ? library('alerts') + ' ' + alerts : undefined;
    const unreadBadge = unread > 0 && (
        <Badge variant="secondary" title={library('inbox')} className="h-5 min-w-5 bg-primary/10 px-1.5 text-primary tabular-nums">
            {unread}
        </Badge>
    );
    const alertBadge = alerts > 0 && (
        <Badge variant="outline" title={library('alerts')} className="h-5 gap-1 border-destructive/30 px-1.5 text-destructive tabular-nums">
            <TriangleAlert />
            {alerts}
        </Badge>
    );

    return (
        <div className="mx-auto w-full min-w-0 max-w-6xl space-y-4 p-4 text-foreground sm:p-6">
            <header className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl font-semibold">{t('Reports')}</h1>
                <div className="flex flex-wrap items-center gap-2">
                    <SentReportShares />
                    <ReportMetricsButton />
                </div>
            </header>
            <Tabs value={active} onValueChange={select} className="min-w-0 gap-5">
                <div className="overflow-x-auto">
                    <TabsList activateOnFocus={false} variant="line" aria-label={t('Reports')} className="gap-3 p-0 group-data-horizontal/tabs:h-11 sm:gap-7">
                        <TabsTrigger className={tabClass} value="mine">
                            {library('mine')}
                        </TabsTrigger>
                        <TabsTrigger className={tabClass} value="shared">
                            {grant('shared')}
                        </TabsTrigger>
                        <TabsTrigger
                            className={tabClass}
                            value="automation"
                            aria-label={automation('title')}
                            aria-description={[unreadLabel, alertLabel].filter(Boolean).join(' · ') || undefined}
                        >
                            {automation('title')}
                            {unreadBadge}
                            {alertBadge}
                        </TabsTrigger>
                    </TabsList>
                </div>
                <TabsContent value="mine">
                    <PersonalReportList userId={userId} />
                </TabsContent>
                <TabsContent value="shared">
                    <SharedReportList schedules={data} />
                </TabsContent>
                <TabsContent value="automation">
                    <Tabs value={state.view} onValueChange={selectView} className="gap-5">
                        <TabsList activateOnFocus={false} aria-label={automation('title')} className="max-w-full">
                            <TabsTrigger value="schedules" aria-label={library('plans')} aria-description={alertLabel}>
                                {library('plans')}
                                {alertBadge}
                            </TabsTrigger>
                            <TabsTrigger value="inbox" aria-label={library('mailbox')} aria-description={unreadLabel}>
                                {library('mailbox')}
                                {unreadBadge}
                            </TabsTrigger>
                        </TabsList>
                        {data ? (
                            <>
                                <TabsContent value="schedules" className="min-w-0 space-y-4">
                                    <p className="text-sm text-muted-foreground">{automation(isDesktopRuntime() ? 'desktop' : 'server')}</p>
                                    <ScheduleList data={data} attention={state.attention} onAttentionChange={attention => void setState({ attention })} />
                                </TabsContent>
                                <TabsContent value="inbox" className="min-w-0">
                                    <ReportInbox entries={entries} unreadOnly={state.unread} onUnreadOnlyChange={unread => void setState({ unread })} />
                                </TabsContent>
                            </>
                        ) : schedules.isError ? (
                            <div role="alert" className="space-y-2 rounded-lg border p-6">
                                <p className="text-sm text-destructive">{automation('error')}</p>
                                <Button variant="outline" onClick={() => void schedules.refetch()}>
                                    {t('Library.Retry')}
                                </Button>
                            </div>
                        ) : (
                            <DelayedLoader variant="skeleton" label={automation('loading')} />
                        )}
                    </Tabs>
                </TabsContent>
            </Tabs>
        </div>
    );
}
