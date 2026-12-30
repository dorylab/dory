import type { readConnection } from '@/lib/server/report-sharing/connection';

export type ConnectionStatus = Awaited<ReturnType<typeof readConnection>>;
export type Attempt = { id: string; url: string; code: string };
export type Change =
    | { action: 'start'; origin?: string; bindingId?: string }
    | { action: 'cancel' | 'poll'; id: string }
    | { action: 'disconnect' | 'activate'; bindingId: string }
    | { action: 'wake' };

export async function shareConnectionRequest<T>(change?: Change): Promise<T> {
    const response = await fetch('/api/report-sharing/connection', {
        method: change ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: change ? JSON.stringify(change) : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error ?? 'UNAVAILABLE');
    return data;
}
