'use client';

import { createContext, Fragment, type ReactNode, useContext, useEffect, useState } from 'react';
import { canOpenView, isPluginConnection, type AppSession } from '@dory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { LoaderCircle, Unplug } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { allowsConnectionPath } from '@/lib/apps/navigation';
import { appsBridge, useAppError } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';

type Props = { connectionId: string; viewId: string; children: (session: AppSession) => ReactNode };

export function AppFailure({ error, retry }: { error: unknown; retry: () => void }) {
    const message = useAppError();
    const t = useTranslations('AppCenter');
    const { organization } = useParams<{ organization: string }>();
    const base = '/' + encodeURIComponent(organization);
    return (
        <div role="alert" className="m-auto flex max-w-md flex-col items-center gap-4 p-8 text-center">
            <Unplug className="size-6 text-muted-foreground" />
            <p className="text-sm">{message(error)}</p>
            <div className="flex gap-2">
                <Button variant="outline" onClick={retry}>
                    {t('retry')}
                </Button>
                <Button asChild>
                    <Link href={base + '/apps'}>{t('title')}</Link>
                </Button>
            </div>
        </div>
    );
}

type SessionState = { scope: string; session?: AppSession; error?: Error };
const PluginSession = createContext<{ session?: AppSession; error?: Error; retry: () => void } | null>(null);

export function usePluginSession() {
    const value = useContext(PluginSession);
    if (!value) throw new Error('Missing PluginSessionProvider');
    return value;
}

// The organization shell survives view changes. Keep one driver session per authorized connection.
export function PluginSessionProvider({ children }: { children: ReactNode }) {
    const { connectionId } = useParams<{ connectionId?: string }>();
    const path = usePathname();
    const access = useCurrentOrganizationAccess();
    const user = access.isSuccess ? access.data : undefined;
    const permissions = user?.permissions;
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState<SessionState>();
    const scope =
        user &&
        permissions?.workspace.read &&
        permissions.connection.read &&
        permissions.data.read &&
        isPluginConnection(connectionId) &&
        allowsConnectionPath(path, connectionId, isDesktopRuntime())
            ? JSON.stringify([user.organizationId, user.userId, connectionId, attempt])
            : undefined;

    useEffect(() => {
        if (!scope || !connectionId || !window.doryApps) return;
        let disposed = false;
        let id: string | undefined;
        const bridge = appsBridge();
        const fail = (reason: string) => setState({ scope, error: new Error(reason) });
        const unsubscribe = bridge.onEvent(event => {
            if (event.type === 'closed' && id === event.sessionId) fail(event.reason);
        });
        const timeout = setTimeout(() => {
            disposed = true;
            fail('DRIVER_TIMEOUT');
        }, 35000);
        void bridge
            .open(connectionId)
            .then(session => {
                clearTimeout(timeout);
                id = session.sessionId;
                if (disposed || session.connection.id !== connectionId) {
                    void bridge.close(id).catch(() => {});
                    if (!disposed) fail('FORBIDDEN');
                    return;
                }
                setState({ scope, session });
            })
            .catch(reason => {
                clearTimeout(timeout);
                if (!disposed) fail(String(reason));
            });
        return () => {
            disposed = true;
            clearTimeout(timeout);
            unsubscribe();
            if (id) void bridge.close(id).catch(() => {});
            setState(previous => (previous?.scope === scope ? undefined : previous));
        };
    }, [connectionId, scope]);

    const current = state?.scope === scope ? state : undefined;
    const error =
        current?.error ??
        (connectionId && isPluginConnection(connectionId) && (!scope || (typeof window !== 'undefined' && !window.doryApps)) ? new Error('FORBIDDEN') : undefined);
    return <PluginSession.Provider value={{ session: current?.session, error, retry: () => setAttempt(n => n + 1) }}>{children}</PluginSession.Provider>;
}

export function PluginSessionBoundary({ connectionId, viewId, children }: Props) {
    const { session, error, retry } = usePluginSession();
    if (error) return <AppFailure retry={retry} error={error} />;
    if (!session || session.connection.id !== connectionId) return <LoaderCircle role="status" className="m-auto size-5 animate-spin text-muted-foreground" />;
    const view = session.manifest.workspace.views.find(v => ('builtin' in v ? v.builtin === viewId : v.id === viewId));
    if (!view || !canOpenView(view, session)) return <AppFailure retry={retry} error="FORBIDDEN" />;
    return <Fragment key={session.sessionId + ':' + viewId}>{children(session)}</Fragment>;
}
