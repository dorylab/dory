'use client';

import { useMutation } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRef, useSyncExternalStore } from 'react';

import { releaseAlbumStorageKey } from '@/components/release-album/edition';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { authClient } from '@/lib/auth-client';
import { Button } from '@/registry/new-york-v4/ui/button';
import fish from './fish.png';
import styles from './welcome.module.css';

const subscribe = () => () => {};

export default function WelcomePageClient({ pendingUserId, canRecover }: { pendingUserId?: string; canRecover: boolean }) {
    const t = useTranslations('Welcome');
    const hydrated = useSyncExternalStore(
        subscribe,
        () => true,
        () => false,
    );
    const canResume = Boolean(pendingUserId) || canRecover;
    const inFlight = useRef(false);
    const start = useMutation({
        retry: false,
        mutationFn: async (retry: boolean) => {
            // Recovery restores the original session and workspace. Never run
            // account creation or workspace provisioning on a return visit.
            if (canRecover && !pendingUserId) {
                const recovery = await fetch('/api/auth/anonymous/recover', { method: 'POST' });
                if (recovery.status === 401) throw new Error('recovery-expired');
                if (!recovery.ok) throw new Error('recover');
                return;
            }

            // The server already checked the session on entry. Only a failed attempt
            // may have established a new session since then.
            let newUserId = pendingUserId;
            if (retry && !pendingUserId) {
                const session = await authClient.getSession();
                if (session.error) throw new Error('session');
                if (session.data && !session.data.user.isAnonymous) return;
                newUserId = session.data?.user.id;
            }
            if (!newUserId) {
                const signIn = await authClient.signIn.anonymous({
                    fetchOptions: navigator.onLine ? {} : { headers: { 'x-dory-offline': '1' } },
                });
                // Another window may have opened or signed out of a workspace.
                // Let the server choose the current home or the recovery screen.
                if (signIn.error?.code === 'WORKSPACE_ALREADY_EXISTS') return;
                if (signIn.error || !signIn.data?.user.id) throw new Error('sign-in');
                newUserId = signIn.data.user.id;
            }

            const response = await fetch('/api/auth/anonymous/bootstrap', { method: 'POST' });
            if (!response.ok || !(await response.json()).organizationSlug) throw new Error('bootstrap');

            if (newUserId) {
                try {
                    localStorage.setItem(releaseAlbumStorageKey(newUserId), 'seen');
                } catch {
                    // Workspaces also work when browser storage is unavailable.
                }
            }
        },
        // Resolve the current workspace on the server, including legacy desktop workspace mappings.
        onSuccess: () => window.location.replace('/'),
        onError: () => {
            inFlight.current = false;
        },
    });
    const starting = start.isPending || start.isSuccess;

    return (
        <main className="relative isolate flex min-h-dvh items-center justify-center overflow-clip bg-background px-6 py-[4dvh] text-center text-foreground">
            <div className={styles.wave} aria-hidden="true" />
            <div className={styles.content}>
                <Image src={fish} alt="" className={styles.mark} unoptimized preload draggable={false} />
                <h1 className="text-balance font-semibold tracking-tight">{t('Title')}</h1>
                <p className="mt-3 max-w-md text-balance leading-relaxed text-foreground/85">{t('Description')}</p>
                <Button
                    className={`group min-w-56 gap-3 rounded-full text-base font-semibold has-[>svg]:px-7 motion-reduce:transition-none ${styles.start}`}
                    type="button"
                    size="lg"
                    disabled={!hydrated || starting}
                    aria-busy={starting}
                    onClick={() => {
                        // Guard rapid clicks before React Query has rendered its pending state.
                        if (inFlight.current) return;
                        inFlight.current = true;
                        start.mutate(start.isError);
                    }}
                    data-testid="start-local-workspace"
                >
                    {starting ? (
                        <>
                            <DelayedLoader variant="inline" className="size-4" />
                            {t('Starting')}
                        </>
                    ) : (
                        <>
                            {canResume ? t('Resume') : t('Start')}
                            <ArrowRight className="size-5 motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
                        </>
                    )}
                </Button>
                {start.isError && (
                    <p role="alert" className="mt-3 max-w-sm text-sm text-destructive">
                        {t(start.error.message === 'recovery-expired' ? 'Errors.RecoveryExpired' : 'Errors.StartFailed')}
                    </p>
                )}
                <p className="mt-5 text-sm text-foreground/80">
                    {t('HaveAccount')}{' '}
                    <Link
                        href="/sign-in"
                        prefetch={false}
                        aria-disabled={starting}
                        onClick={event => starting && event.preventDefault()}
                        className="rounded-sm px-1 py-1 font-semibold text-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        {t('SignIn')}
                    </Link>
                </p>
            </div>
        </main>
    );
}
