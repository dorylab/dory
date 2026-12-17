'use client';

import type { DesktopDevBridge } from '@dory/app-host/dev-services';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale } from 'next-intl';
import { workspaceEntry } from '@/lib/apps/workspace';
import { useParams, useRouter } from 'next/navigation';
import { canOpenSessionView, type AppSession, type DevProject } from '@getdory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { applyHotUpdate, devPath } from '@/lib/apps/development';
import { Authorization } from './authorization';

declare global {
    interface Window {
        doryAppDev?: DesktopDevBridge;
    }
}

type SessionState = { scope: string; session?: AppSession; error?: unknown };
type Development = {
    locale: string;
    setLocale: (locale: string) => void;
    bridge: DesktopDevBridge;
    projects: DevProject[];
    active?: DevProject;
    session?: AppSession;
    loading: boolean;
    error?: unknown;
    reload: () => void;
};
const DevelopmentContext = createContext<Development | null | undefined>(null);
export const useDevelopment = () => useContext(DevelopmentContext);

export function DevelopmentHost({ children }: { children: ReactNode }) {
    const [bridge, setBridge] = useState<DesktopDevBridge | null>();
    useEffect(() => {
        setBridge(isDesktopRuntime() ? (window.doryAppDev ?? null) : null);
    }, []);
    const { organization, devId, devViewId } = useParams<{ organization: string; devId?: string; devViewId?: string }>();
    const hostLocale = useLocale();
    const [language, chooseLanguage] = useState<{ devId?: string; locale: string }>();
    const router = useRouter();
    const access = useCurrentOrganizationAccess();
    const permissions = access.data?.permissions;
    const user = access.isSuccess && permissions?.workspace.read && permissions.connection.read && permissions.data.read ? access.data : undefined;
    const key = ['app-development', user?.organizationId, user?.userId];
    const client = useQueryClient();
    const projects = useQuery({
        queryKey: key,
        enabled: !!bridge && !!user,
        queryFn: () => bridge!.list(),
        retry: 1,
        networkMode: 'always',
        staleTime: Infinity,
        gcTime: 0,
    });
    const list = projects.isSuccess ? projects.data : [];
    const pending = list.find(item => item.status === 'pending');
    const active = list.find(item => item.id === devId && item.status === 'ready');
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState<SessionState>();
    const scope =
        active && user && devViewId && active.manifest.workspace.views.some(view => view.id === devViewId)
            ? JSON.stringify([user.organizationId, user.userId, active.id, devViewId, attempt])
            : undefined;

    useEffect(
        () =>
            bridge?.onEvent(event => {
                if (event.type === 'backend') return;
                if (event.type === 'hot') {
                    const filter = { queryKey: ['app-development'] };
                    if (client.isFetching(filter)) {
                        // A build may recover while the preceding failure notification is still resolving.
                        void client.invalidateQueries(filter);
                    } else {
                        client.setQueriesData<DevProject[]>(filter, projects => projects && applyHotUpdate(projects, event));
                    }
                    return;
                }
                if (event.id === devId && event.type === 'stopped') router.replace('/' + encodeURIComponent(organization) + '/apps?tab=development');
                void client.invalidateQueries({ queryKey: ['app-development'] }).then(() => {
                    if (event.id === devId && event.type === 'reload') setAttempt(n => n + 1);
                });
            }),
        [bridge, client, devId, router, organization],
    );
    useEffect(() => {
        if (active && !scope) router.replace(devPath(organization, active.id, active.manifest.workspace.defaultView));
    }, [scope, organization, active, router]);

    // A dedicated session never flows into the installed-app registry or the normal connection switcher.
    useEffect(() => {
        if (!scope || !bridge || !devId || !devViewId) return;
        let disposed = false;
        let id: string | undefined;
        const close = () => {
            if (id) void bridge.close(id).catch(() => {});
        };
        const timeout = setTimeout(() => {
            disposed = true;
            setState({ scope, error: 'DRIVER_TIMEOUT' });
        }, 35000);
        void bridge.open(devId, devViewId).then(
            session => {
                clearTimeout(timeout);
                id = session.sessionId;
                if (disposed) return close();
                const view = session.manifest.workspace.views.find(v => v.id === devViewId);
                if (!view || !canOpenSessionView(view, session)) {
                    close();
                    id = undefined;
                    setState({ scope, error: 'FORBIDDEN' });
                    return;
                }
                setState({ scope, session });
            },
            error => {
                clearTimeout(timeout);
                if (!disposed) setState({ scope, error });
            },
        );
        return () => {
            disposed = true;
            clearTimeout(timeout);
            close();
            setState(previous => (previous?.scope === scope ? undefined : previous));
        };
    }, [scope, bridge, devId, devViewId]);
    const current = scope && state?.scope === scope ? state : undefined;
    const value: Development | null | undefined =
        bridge === undefined || access.isPending
            ? undefined
            : bridge && user
              ? {
                    bridge,
                    locale: language && language.devId === devId ? language.locale : hostLocale,
                    setLocale: locale => chooseLanguage({ devId, locale }),
                    projects: list,
                    active,
                    session: current?.session,
                    error: projects.error ?? current?.error,
                    loading: projects.isPending || Boolean(active && !current),
                    reload: () => {
                        if (projects.isError) void projects.refetch();
                        else setAttempt(n => n + 1);
                    },
                }
              : null;
    return (
        <DevelopmentContext.Provider value={value}>
            {children}
            {value && pending && (
                <Authorization
                    key={pending.id + ':' + pending.revision}
                    project={pending}
                    bridge={value.bridge}
                    onApproved={() => {
                        router.push(workspaceEntry(devPath(organization, pending.id, pending.manifest.workspace.defaultView), pending.manifest));
                    }}
                />
            )}
        </DevelopmentContext.Provider>
    );
}
