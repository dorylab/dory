'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/registry/new-york-v4/ui/alert-dialog';
import { Button } from '@/registry/new-york-v4/ui/button';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';

const GuestContext = createContext({
    guest: false,
    enabled: true,
    confirm: async () => true,
    revoke: () => {},
    message: (text: string) => text,
});
export const useGuestAi = () => useContext(GuestContext);

async function consentRequest(id: string, consent?: boolean): Promise<boolean> {
    const response = await fetch('/api/desktop/guest-ai', {
        method: consent === undefined ? 'GET' : 'POST',
        headers: { 'x-dory-guest-id': id, 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: consent === undefined ? undefined : JSON.stringify({ consent }),
    });
    if (!response.ok) throw new Error('AI_GUEST_UNAVAILABLE');
    return (await response.json()).consented === true;
}

export function GuestAiProvider({ user, children }: { user: { id: string } | null; children: ReactNode }) {
    if (!user || !isDesktopRuntime() || !isAnonymousUser(user)) return children;
    return (
        <Consent key={user.id} id={user.id}>
            {children}
        </Consent>
    );
}

function Consent({ id, children }: { id: string; children: ReactNode }) {
    const t = useTranslations('GuestAi');
    const client = useQueryClient();
    const key = ['desktop-guest-ai', id];
    const mounted = useRef(true);
    const { isPending, refetch, data: allowed } = useQuery({ queryKey: key, queryFn: () => consentRequest(id), retry: false, networkMode: 'always' });
    const [open, setOpen] = useState(false);
    const pending = useRef<((ok: boolean) => void)[]>([]);
    const resolve = useCallback((ok: boolean) => {
        setOpen(false);
        pending.current.splice(0).forEach(done => done(ok));
    }, []);
    useEffect(() => {
        mounted.current = true;
        const requests = pending.current;
        return () => {
            mounted.current = false;
            requests.splice(0).forEach(done => done(false));
        };
    }, []);
    const mutation = useMutation({
        networkMode: 'always',
        mutationFn: (allow: boolean) => consentRequest(id, allow),
        onMutate: () => client.cancelQueries({ queryKey: key }),
        onSuccess: allowed => {
            client.setQueryData(key, allowed);
            resolve(allowed);
            if (!allowed) toast.success(t('revoked'));
        },
        onError: () => toast.error(t('unavailable')),
    });
    const enabled = allowed === true && !mutation.isPending;
    const confirm = useCallback(async () => {
        const authorized = enabled || (isPending && (await refetch()).data);
        if (!mounted.current) return false;
        if (authorized) return true;
        setOpen(true);
        return new Promise<boolean>(done => pending.current.push(done));
    }, [enabled, isPending, refetch]);
    const message = useCallback(
        (text: string) => {
            if (text.includes('AI_GUEST_QUOTA_EXCEEDED')) return t('quota');
            if (/AI_GUEST_(RATE_LIMITED|CONCURRENCY)/.test(text)) return t('rate');
            if (text.includes('AI_GUEST_INPUT_TOO_LARGE')) return t('large');
            if (text.includes('AI_GUEST_')) return t('unavailable');
            return text;
        },
        [t],
    );
    return (
        <GuestContext.Provider value={{ guest: true, enabled, confirm, revoke: () => mutation.mutate(false), message }}>
            {children}
            <AlertDialog
                open={open}
                onOpenChange={next => {
                    if (!next && !mutation.isPending) resolve(false);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('title')}</AlertDialogTitle>
                        <AlertDialogDescription>{t('description')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <p className="text-sm text-muted-foreground">{t('trial')}</p>
                    <AlertDialogFooter>
                        <Button variant="outline" disabled={mutation.isPending} onClick={() => resolve(false)}>
                            {t('cancel')}
                        </Button>
                        <Button disabled={mutation.isPending} onClick={() => mutation.mutate(true)}>
                            {t('allow')}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </GuestContext.Provider>
    );
}
