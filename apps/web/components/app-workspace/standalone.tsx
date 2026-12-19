'use client';

import { canOpenSessionView } from '@getdory/app-protocol';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { Explorer } from './plugin-explorer';
import { AppFailure, usePluginSession } from './session';
import { SnapshotConsole } from './snapshot-console';
import { PluginPage } from './workspace';

export function StandaloneWorkspace({ organization, standaloneAppId, viewId }: { organization: string; standaloneAppId: string; viewId: string }) {
    const { session, error, retry } = usePluginSession();
    if (error) return <AppFailure error={error} retry={retry} />;
    if (!session) return <DelayedLoader />;
    const view = session.manifest.workspace.views.find(item => item.id === viewId);
    if (!session.standalone || session.manifest.id !== standaloneAppId || !view || !canOpenSessionView(view, session)) return <AppFailure error="FORBIDDEN" retry={retry} />;
    if ('path' in view) return <PluginPage key={session.sessionId} session={session} organization={organization} connectionId={session.connection.id} viewId={viewId} />;
    if (view.builtin === 'dory.explorer') return <Explorer key={session.sessionId} session={session} organization={organization} />;
    return <SnapshotConsole key={session.sessionId} session={session} organization={organization} />;
}
