'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { canOpenView, isPluginConnection, type AppSession } from '@dory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { LoaderCircle, Unplug } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { appsBridge, useAppError, useAppNavigation } from '@/lib/apps/client';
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

export function PluginSessionBoundary(props: Props) {
    const [attempt, retry] = useState(0);
    return <Session key={JSON.stringify([props.connectionId, props.viewId, attempt])} {...props} retry={() => retry(n => n + 1)} />;
}

function Session({ connectionId, viewId, children, retry }: Props & { retry: () => void }) {
    const [session, setSession] = useState<AppSession>();
    const [error, setError] = useState<Error>();
    useAppNavigation(error ? null : session);
    // A session is an exclusive native resource. It must close on unmount, even when open() resolves late.
    useEffect(() => {
        let disposed = false;
        let id: string | undefined;
        if (!isDesktopRuntime() || !isPluginConnection(connectionId) || !window.doryApps) return;
        const bridge = appsBridge();
        const unsubscribe = bridge.onEvent(event => {
            if (event.type === 'closed' && id === event.sessionId) setError(new Error(event.reason));
        });
        const timeout = setTimeout(() => {
            disposed = true;
            setError(new Error('DRIVER_TIMEOUT'));
        }, 35000);
        void bridge
            .open(connectionId)
            .then(value => {
                clearTimeout(timeout);
                id = value.sessionId;
                if (disposed) {
                    void bridge.close(id).catch(() => {});
                    return;
                }
                const view = value.manifest.workspace.views.find(v => (viewId === 'dory.explorer' ? 'builtin' in v && v.builtin === viewId : 'path' in v && v.id === viewId));
                if (!view || !canOpenView(view, value)) {
                    void bridge.close(id).catch(() => {});
                    setError(new Error('FORBIDDEN'));
                    return;
                }
                setSession(value);
            })
            .catch(reason => {
                clearTimeout(timeout);
                if (!disposed) setError(new Error(String(reason)));
            });
        return () => {
            disposed = true;
            clearTimeout(timeout);
            unsubscribe();
            if (id) void bridge.close(id).catch(() => {});
        };
    }, [connectionId, viewId]);
    if (error || !isDesktopRuntime() || !isPluginConnection(connectionId) || (typeof window !== 'undefined' && !window.doryApps))
        return <AppFailure retry={retry} error={error ?? 'FORBIDDEN'} />;
    if (!session) return <LoaderCircle role="status" className="m-auto size-5 animate-spin text-muted-foreground" />;
    return children(session);
}
