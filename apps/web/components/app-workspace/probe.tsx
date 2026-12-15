'use client';

import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { appsKey, useApps } from '@/lib/apps/client';
import { mountFrame } from '@/lib/apps/frame';
import { useServerApps } from '@/lib/apps/transport';

// Run in the persistent shell. Probes can only acknowledge ready, never access a driver.
export function AppProbeHost() {
    const apps = useApps(true);
    const server = useServerApps();
    const client = useQueryClient();
    const probe = apps.data?.probe;
    const { mutate } = useMutation({
        mutationFn: ({ token, success }: { token: string; success: boolean }) => server!.probe(token, success),
        onSettled: () => client.invalidateQueries({ queryKey: appsKey }),
        retry: 1,
    });
    useEffect(() => {
        if (!probe || !server) return;
        const pending = new Set(probe.paths);
        let done = false;
        function finish(success: boolean) {
            if (!done && probe) mutate({ token: probe.token, success });
            done = true;
        }
        const timeout = setTimeout(() => finish(false), 20000);
        const cleanups = probe.paths.map(path => {
            const frame = document.createElement('iframe');
            frame.hidden = true;
            frame.title = probe.appId;
            frame.sandbox.add('allow-scripts');
            frame.referrerPolicy = 'no-referrer';
            document.body.appendChild(frame);
            let current: MessagePort | undefined;
            const off = mountFrame(
                frame,
                '/dory-app/' + probe.appId + '/' + probe.version,
                path,
                port => {
                    current = port;
                    port.onmessage = ({ data }) => {
                        if (done || data?.method !== 'ready' || typeof data.id !== 'string') return;
                        pending.delete(path);
                        if (!pending.size) finish(true);
                        port.close();
                    };
                },
                probe.apiVersion,
            );
            return () => {
                off();
                current?.close();
                frame.remove();
            };
        });
        return () => {
            done = true;
            clearTimeout(timeout);
            for (const cleanup of cleanups) cleanup();
        };
    }, [probe, server, mutate]);
    return null;
}
