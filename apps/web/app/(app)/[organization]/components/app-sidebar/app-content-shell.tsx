'use client';

import { WorkReportNotice } from '@/components/work-documents/work-report-rollout';
import { isPluginConnection } from '@getdory/app-protocol';
import { useAppsEnabled, useServerApps } from '@/lib/apps/transport';
import { allowsConnectionPath } from '@/lib/apps/navigation';
import { pageCapability, firstWorkspacePage } from '@/lib/organization/feature-navigation';
import { hasCapability } from '@dory/shared/types/organization';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useCurrentOrganizationAccess, useOrganizationContentPath } from '../organization-context';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ReactNode, useEffect } from 'react';
import { useAtom, useAtomValue } from 'jotai';

import { cn } from '@dory/web-utils';
import { databasesAtom, tablesAtom } from '@/shared/stores/app.store';
import { connectionLoadingMessageAtom, connectionSwitchingAtom } from '../../connections/states';
import { SettingsViewport } from '../../settings/settings-viewport';

export function AppContentShell({ children, settingsModal }: { children: ReactNode; settingsModal: ReactNode }) {
    const path = useOrganizationContentPath();
    const access = useCurrentOrganizationAccess();
    const permissions = !access.isError ? access.data?.permissions : undefined;
    const labels = useTranslations('OrganizationSettings.Management.Features');
    const params = useParams<{ organization: string; connectionId?: string | string[]; connection?: string | string[] }>();
    const t = useTranslations('AppSidebar');
    const routeConnectionParam = params?.connectionId ?? params?.connection;
    const routeConnectionId = Array.isArray(routeConnectionParam) ? routeConnectionParam[0] : routeConnectionParam;
    const required = pageCapability(path, routeConnectionId);
    const server = useServerApps();
    const managingApps = server?.platformAdmin && !routeConnectionId && path === `/${params.organization}/apps`;
    const allowed = allowsConnectionPath(path, routeConnectionId, useAppsEnabled()) && (!required || (permissions && (managingApps || hasCapability(permissions, required))));
    const [connectionSwitching, setConnectionSwitching] = useAtom(connectionSwitchingAtom);
    const loadingMessage = useAtomValue(connectionLoadingMessageAtom);
    const databasesState = useAtomValue(databasesAtom);
    const tablesState = useAtomValue(tablesAtom);

    const targetConnectionId = connectionSwitching?.connectionId ?? null;
    const isTargetRoute = Boolean(targetConnectionId && routeConnectionId === targetConnectionId);
    const databasesReady = Boolean(targetConnectionId && databasesState.connectionId === targetConnectionId && !databasesState.loading);
    const tablesReady = Boolean(targetConnectionId && !tablesState.loading && tablesState.connectionId === targetConnectionId);
    const transitionReady = isPluginConnection(targetConnectionId) || Boolean(isTargetRoute && databasesReady && tablesReady);

    useEffect(() => {
        if (!connectionSwitching) return;

        if (transitionReady) {
            const readyTimer = window.setTimeout(() => {
                setConnectionSwitching(null);
            }, 200);

            return () => window.clearTimeout(readyTimer);
        }

        const fallbackTimer = window.setTimeout(() => {
            setConnectionSwitching(null);
        }, 5000);

        return () => window.clearTimeout(fallbackTimer);
    }, [connectionSwitching, setConnectionSwitching, transitionReady]);

    return (
        <div className={cn('relative flex min-h-0 min-w-0 flex-1 flex-col overflow-auto', routeConnectionId && 'md:border-l')}>
            {allowed && <WorkReportNotice path={path} />}
            <SettingsViewport modal={settingsModal}>
                {allowed ? (
                    children
                ) : permissions || access.isError ? (
                    <div className="m-auto space-y-3 p-6 text-center">
                        <p>{labels('Unavailable')}</p>
                        <Link className="text-sm underline" href={`/${params.organization}/${firstWorkspacePage(permissions)}`}>
                            {labels('GoHome')}
                        </Link>
                    </div>
                ) : (
                    <DelayedLoader variant="inline" label={labels('Loading')} className="m-auto size-5" />
                )}
            </SettingsViewport>
            {connectionSwitching && !isPluginConnection(targetConnectionId) ? (
                <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-background/95 text-foreground">
                    <DelayedLoader variant="inline" className="h-6 w-6 text-primary" />
                    <div className="text-sm font-medium">{t('SQLConsole')}</div>
                    {loadingMessage ? <div className="text-xs text-muted-foreground">{loadingMessage}</div> : null}
                </div>
            ) : null}
        </div>
    );
}
