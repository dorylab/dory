'use client';

import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Column, DriverCall, ScanPage } from '@getdory/app-protocol';
import { useFrameBridge } from '@/components/app-development/frame';
import { requestToken } from '@/lib/apps/frame';

const readOptions = { networkMode: 'always', staleTime: Infinity, gcTime: 0, retry: false } as const;
type ReadResults = { listDatabases: { database: string }[]; listTables: string[]; describeTable: Column[]; scan: ScanPage };

export function useDriverRequest(sessionId: string) {
    const { bridge } = useFrameBridge();
    return useCallback(
        async (call: DriverCall, signal: AbortSignal) => {
            signal.throwIfAborted();
            if (!bridge) throw new Error('DRIVER_UNAVAILABLE');
            const id = requestToken();
            const cancel = () => void bridge.cancel(sessionId, id).catch(() => {});
            signal.addEventListener('abort', cancel, { once: true });
            try {
                const response = await bridge.call(sessionId, id, call);
                signal.throwIfAborted();
                return response;
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        },
        [bridge, sessionId],
    );
}

export function useExplorerRead<M extends keyof ReadResults>(sessionId: string, call: DriverCall & { method: M }, enabled = true) {
    const request = useDriverRequest(sessionId);
    return useQuery({
        ...readOptions,
        enabled,
        queryKey: ['plugin-explorer', sessionId, call],
        queryFn: async ({ signal }) => (await request(call, signal)) as ReadResults[M],
    });
}
