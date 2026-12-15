'use client';

import { createContext, useContext, useEffect, type RefObject } from 'react';
import type { DesktopDevBridge } from '@getdory/app-protocol';
import { frameDiagnostic, type DevRequest, type PageBridge } from '@/lib/apps/development';
import { useAppsClient } from '@/lib/apps/transport';

export const DevelopmentFrame = createContext<{
    id: string;
    bridge: PageBridge;
    events: DesktopDevBridge;
    locale: string;
    onError: (message: string) => void;
    record: (entry: DevRequest) => void;
} | null>(null);

export function useFrameBridge() {
    const app = useAppsClient();
    const dev = useContext(DevelopmentFrame);
    return { bridge: dev?.bridge ?? app, dev };
}

export function useFrameUpdates(frame: RefObject<HTMLIFrameElement | null>, origin: string, enabled: boolean) {
    const dev = useContext(DevelopmentFrame);
    useEffect(() => {
        if (!dev || !enabled) return;
        dev.onError('');
        let revision = -1;
        const unsubscribe = dev.events.onEvent(event => {
            if (event.type !== 'hot' || event.id !== dev.id || event.revision <= revision) return;
            revision = event.revision;
            frame.current?.contentWindow?.postMessage(event.update, origin);
        });
        function receive(event: MessageEvent) {
            const message = frameDiagnostic(frame.current?.contentWindow, origin, event);
            if (message !== undefined) dev?.onError(message);
        }
        window.addEventListener('message', receive);
        return () => {
            unsubscribe();
            window.removeEventListener('message', receive);
        };
    }, [dev, enabled, frame, origin]);
}
