'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { toast } from 'sonner';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { useAiSettings } from '@/lib/client/ai-settings';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/registry/new-york-v4/ui/alert-dialog';
import { Button } from '@/registry/new-york-v4/ui/button';

type ConsentStatus = 'pending' | 'allowed' | 'declined';
type Decision = 'allowed' | 'declined' | 'cancelled';

const GuestContext = createContext({
    guest: false,
    desktop: false,
    enabled: !isDesktopRuntime(),
    busy: false,
    confirm: async (): Promise<Decision> => (isDesktopRuntime() ? 'cancelled' : 'allowed'),
    enable: () => {},
    revoke: () => {},
    message: (text: string) => text,
});
export const useGuestAi = () => useContext(GuestContext);

async function consentRequest(id: string, consent?: boolean, signal?: AbortSignal): Promise<ConsentStatus> {
    const timeout = AbortSignal.timeout(8_000);
    const response = await fetch('/api/desktop/guest-ai', {
        method: consent === undefined ? 'GET' : 'POST',
        headers: { 'x-dory-guest-id': id, 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: consent === undefined ? undefined : JSON.stringify({ consent }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error('AI_GUEST_UNAVAILABLE');
    const { status } = await response.json();
    if (status !== 'pending' && status !== 'allowed' && status !== 'declined') throw new Error('AI_GUEST_UNAVAILABLE');
    return status;
}

function consentQuery(id: string) {
    return queryOptions({
        queryKey: ['desktop-guest-ai', id],
        queryFn: ({ signal }) => consentRequest(id, undefined, signal),
        retry: false,
        networkMode: 'always',
        meta: { silentError: true },
    });
}

export function GuestAiProvider({ user, children }: { user: { id: string } | null; children: ReactNode }) {
    if (!user || !isDesktopRuntime()) return children;
    return (
        <Consent key={user.id} id={user.id} guest={isAnonymousUser(user)}>
            {children}
        </Consent>
    );
}

function Consent({ id, guest, children }: { id: string; guest: boolean; children: ReactNode }) {
    const t = useTranslations('GuestAi');
    const setup = useTranslations('AiSetup');
    const settings = useAiSettings();
    const router = useRouter();
    const client = useQueryClient();
    const query = useQuery(consentQuery(id));
    const [open, setOpen] = useState(false);
    // Only the action which opened the dialog may resume. A second click must not
    // queue another upload or chat message behind the same approval.
    const pending = useRef<((decision: Decision) => void) | null>(null);
    const saving = useRef(false);
    const channel = useRef<BroadcastChannel | null>(null);
    const resolve = useCallback((decision: Decision) => {
        setOpen(false);
        pending.current?.(decision);
        pending.current = null;
    }, []);
    useEffect(() => {
        if (typeof BroadcastChannel !== 'undefined') {
            channel.current = new BroadcastChannel('dory-ai-consent');
            channel.current.onmessage = () => {
                // Another window changed the decision. Don't replay a pending action here.
                resolve('cancelled');
                void client.invalidateQueries({ queryKey: consentQuery(id).queryKey });
            };
        }
        return () => {
            channel.current?.close();
            channel.current = null;
            pending.current?.('cancelled');
            pending.current = null;
        };
    }, [client, id, resolve]);

    const mutation = useMutation({
        networkMode: 'always',
        mutationFn: (allow: boolean) => consentRequest(id, allow),
        onMutate: () => client.cancelQueries({ queryKey: consentQuery(id).queryKey }),
        onSuccess: status => {
            client.setQueryData(consentQuery(id).queryKey, status);
            channel.current?.postMessage('changed');
        },
    });
    const save = async (allow: boolean, configure = false) => {
        if (saving.current) return;
        saving.current = true;
        try {
            const status = await mutation.mutateAsync(allow);
            if (status !== (allow ? 'allowed' : 'declined')) throw new Error('Unexpected consent status');
            resolve(allow ? 'allowed' : 'declined');
            if (!allow && !open) toast.success(t('revoked'));
            if (configure) router.push(settings.href);
        } catch {
            resolve('cancelled');
            toast.error(t('saveFailed'));
        } finally {
            saving.current = false;
        }
    };
    const confirm = useCallback((): Promise<Decision> => {
        if (pending.current || saving.current) return Promise.resolve('cancelled');
        return new Promise<Decision>(done => {
            pending.current = done;
            // Recheck the device decision before a new deliberate request, including
            // after account changes or revocation in another window.
            void client.fetchQuery(consentQuery(id)).then(
                status => {
                    if (pending.current !== done) return;
                    if (status === 'pending') setOpen(true);
                    else resolve(status);
                },
                () => {
                    if (pending.current !== done) return;
                    resolve('cancelled');
                    toast.error(t('checkFailed'));
                },
            );
        });
    }, [client, id, resolve, t]);
    const enable = useCallback(() => {
        if (!pending.current && !saving.current) setOpen(true);
    }, []);
    const message = useCallback(
        (text: string) => {
            if (text.includes('AI_GUEST_CONSENT_REQUIRED')) return t('off');
            if (text.includes('AI_GUEST_QUOTA_EXCEEDED')) return t('quota');
            if (/AI_GUEST_(RATE_LIMITED|CONCURRENCY)/.test(text)) return t('rate');
            if (text.includes('AI_GUEST_INPUT_TOO_LARGE')) return t('large');
            if (text.includes('AI_GUEST_')) return t('unavailable');
            return text;
        },
        [t],
    );
    const enabled = query.isSuccess && query.data === 'allowed' && !mutation.isPending;
    return (
        <GuestContext.Provider value={{ desktop: true, guest, enabled, busy: query.isPending || mutation.isPending, confirm, enable, revoke: () => void save(false), message }}>
            {children}
            <AlertDialog
                open={open}
                onOpenChange={next => {
                    if (!next) void save(false);
                }}
            >
                <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid="dory-ai-consent">
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('title')}</AlertDialogTitle>
                        <AlertDialogDescription>{t('description')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    {guest && <p className="text-sm text-muted-foreground">{t('trial')}</p>}
                    {settings.canManage ? (
                        <Button variant="link" className="h-auto w-fit max-w-full whitespace-normal p-0" disabled={mutation.isPending} onClick={() => void save(false, true)}>
                            {setup('OwnModel')}
                        </Button>
                    ) : (
                        <p className="text-sm text-muted-foreground">{setup('ContactAdmin')}</p>
                    )}
                    <AlertDialogFooter>
                        <Button variant="outline" disabled={mutation.isPending} onClick={() => void save(false)}>
                            {t('cancel')}
                        </Button>
                        <Button disabled={mutation.isPending} onClick={() => void save(true)}>
                            {pending.current ? t('allow') : t('enable')}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </GuestContext.Provider>
    );
}
