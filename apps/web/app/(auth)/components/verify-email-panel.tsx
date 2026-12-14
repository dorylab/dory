'use client';
import Link from 'next/link';
import { useState, useEffect } from 'react';
import { cn } from '@dory/web-utils';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { RefreshCcw, Mail } from 'lucide-react';
import { authFetch } from '@/lib/client/auth-fetch';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth-client';
import { getEmailVerificationCallbackURL } from '@/lib/client/auth-runtime';
import { refreshDesktopAuthSnapshot } from '@/lib/client/desktop-auth-snapshot';
import { DelayedLoader } from '@/components/ui/delayed-loader';

export function VerifyEmailPanel(props: {
    defaultEmail: string;
    callbackURL?: string;
    onChangeEmail?: (email: string) => void; //Optional: Allow changing mailboxes within the panel
    onRequestSignIn?: () => void;
    className?: string;
}) {
    const t = useTranslations('Auth');
    const { data: session } = authClient.useSession();
    const [email, setEmail] = useState(props.defaultEmail);
    const [cooldown, setCooldown] = useState(0);
    const [callbackLoading, setCallbackLoading] = useState(false);
    const [resendLoading, setResendLoading] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const callbackURL = props.callbackURL || '/';
    const signInHref = `/sign-in?callbackURL=${encodeURIComponent(callbackURL)}`;

    useEffect(() => {
        if (!cooldown) return;
        const t = setInterval(() => setCooldown(s => (s > 0 ? s - 1 : 0)), 1000);
        return () => clearInterval(t);
    }, [cooldown]);

    useEffect(() => {
        if (!window.authBridge?.onCallback) return;

        const unsubscribe = window.authBridge.onCallback(async deepLink => {
            try {
                const url = new URL(deepLink);
                const error = url.searchParams.get('error');
                if (error) {
                    setErr(t('SignIn.AuthFailed', { error }));
                    return;
                }

                const ticket = url.searchParams.get('ticket');
                if (!ticket) {
                    setErr(t('SignIn.MissingToken'));
                    return;
                }

                setErr(null);
                setMsg(null);
                setCallbackLoading(true);

                const consumeRes = await fetch('/api/electron/auth/consume', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        ticket,
                        anonymousUserId: session?.user?.isAnonymous ? session.user.id : null,
                        anonymousActiveOrganizationId: session?.user?.isAnonymous
                            ? ((session.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId ?? null)
                            : null,
                    }),
                });

                if (!consumeRes.ok) {
                    const data = await consumeRes.json().catch(() => null);
                    throw new Error(data?.error ?? t('SignIn.AuthFailed', { error: 'consume_failed' }));
                }

                await refreshDesktopAuthSnapshot().catch(() => null);
                setMsg(t('SignIn.SuccessRefreshing'));
                window.location.assign(callbackURL);
            } catch {
                setErr(t('SignIn.InvalidCallback'));
            } finally {
                setCallbackLoading(false);
            }
        });

        return () => {
            unsubscribe?.();
        };
    }, [callbackURL, session, t]);

    async function resend() {
        setErr(null);
        setMsg(null);
        setResendLoading(true);
        try {
            const verificationCallbackURL = getEmailVerificationCallbackURL(callbackURL);
            const res = await authFetch('/api/auth/resend-verification', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ email, callbackURL: verificationCallbackURL }),
            });
            const data = await res.json();
            if (!res.ok) {
                setErr(data?.message || t('VerifyEmail.ResendFailed'));
            } else {
                setMsg(data?.message || t('VerifyEmail.Sent'));
                setCooldown(60);
            }
        } catch {
            setErr(t('VerifyEmail.NetworkError'));
        } finally {
            setResendLoading(false);
        }
    }

    return (
        <div className={cn('w-full space-y-4 rounded-xl border border-border bg-card p-4 text-card-foreground md:p-6', props.className)}>
            <div className="flex items-start gap-3">
                <Mail className="mt-0.5 h-5 w-5 text-muted-foreground" />
                <div>
                    <h2 className="text-base font-semibold">{t('VerifyEmail.Title')}</h2>
                    <p className="text-sm text-muted-foreground">
                        {t('VerifyEmail.DescriptionPrefix')}{' '}
                        <span className="font-medium">{email}</span> {t('VerifyEmail.DescriptionSuffix')}
                    </p>
                </div>
            </div>

            <div className="grid gap-3">
                <Label htmlFor="email">{t('VerifyEmail.EmailLabel')}</Label>
                <div className="flex gap-2">
                    <Input id="email" value={email} onChange={e => setEmail(e.target.value.trim())} type="email" className="flex-1" />
                    {props.onChangeEmail && (
                        <Button type="button" variant="secondary" onClick={() => props.onChangeEmail?.(email)}>
                            {t('VerifyEmail.Change')}
                        </Button>
                    )}
                </div>
                <p className="text-xs text-muted-foreground">{t('VerifyEmail.Hint')}</p>
            </div>

            {err && <p className="text-sm text-red-600 dark:text-red-400">{err}</p>}
            {callbackLoading && (
                <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                    <DelayedLoader variant="inline" className="h-4 w-4" />
                    {t('SignIn.Submitting')}
                </p>
            )}
            {msg && <p className="text-sm text-green-600 dark:text-green-400">{msg}</p>}

            <div className="grid gap-2 sm:grid-cols-2">
                {props.onRequestSignIn ? (
                    <Button type="button" onClick={props.onRequestSignIn} variant="outline" className="w-full">
                        {t('VerifyEmail.EmailLinkNotWorkingSignIn')}
                    </Button>
                ) : (
                    <Button asChild variant="outline" className="w-full">
                        <Link href={signInHref}>{t('VerifyEmail.EmailLinkNotWorkingSignIn')}</Link>
                    </Button>
                )}

                <Button type="button" onClick={resend} disabled={resendLoading || cooldown > 0} className="inline-flex w-full items-center justify-center gap-2">
                    {resendLoading ? <DelayedLoader variant="inline" className="h-4 w-4" /> : <RefreshCcw className="h-4 w-4" />}
                    {cooldown > 0 ? t('VerifyEmail.ResendCooldown', { seconds: cooldown }) : t('VerifyEmail.Resend')}
                </Button>
            </div>
        </div>
    );
}
