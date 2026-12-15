'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createSerializer, parseAsString, useQueryState } from 'nuqs';
import { toast } from 'sonner';

import { finishDesktopSignIn } from '@/app/(auth)/components/desktop-auth';
import { parseDesktopAuthCallback } from '@/lib/auth/desktop-sign-in';

const resetPasswordUrl = createSerializer({ token: parseAsString });

export function DesktopAuthCallback() {
    const t = useTranslations('Auth.SignIn');
    const router = useRouter();
    const pathname = usePathname();
    const [callbackURL] = useQueryState('callbackURL', parseAsString);
    const returnTo = pathname === '/sign-in' || pathname === '/sign-up' ? callbackURL : '/';
    const consuming = useRef(false);

    useEffect(() => {
        return window.authBridge?.onCallback(async deepLink => {
            const callback = parseDesktopAuthCallback(deepLink);
            if (callback.type === 'error') {
                toast.error(callback.message ? t('AuthFailed', { error: callback.message }) : t('InvalidCallback'));
                return;
            }
            if (callback.type === 'reset') {
                router.replace(resetPasswordUrl('/reset-password', { token: callback.token }));
                return;
            }
            if (consuming.current) return;
            consuming.current = true;
            const id = toast.loading(t('Submitting'));
            try {
                const response = await fetch('/api/electron/auth/consume', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ticket: callback.ticket }),
                });
                if (!response.ok) throw new Error('Invalid ticket');
                await finishDesktopSignIn(returnTo);
                toast.success(t('SuccessRefreshing'), { id });
            } catch {
                consuming.current = false;
                toast.error(t('InvalidCallback'), { id });
            }
        });
    }, [returnTo, router, t]);

    return null;
}
