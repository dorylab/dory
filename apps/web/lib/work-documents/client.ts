import { authFetch } from '@/lib/client/auth-fetch';

export class WorkRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

export async function workRequest<T>(url: string, body?: unknown, signal?: AbortSignal, view?: 'standalone' | 'embedded'): Promise<T> {
    const response = await authFetch(url, {
        ...(view === 'standalone' ? { headers: { 'x-dory-report-view': view } } : {}),
        ...(body === undefined ? {} : { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        signal,
    });
    if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new WorkRequestError(data?.error ?? data?.message ?? 'Request failed.', response.status);
    }
    return response.json();
}
