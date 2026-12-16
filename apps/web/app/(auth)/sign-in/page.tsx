import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { cn } from '@dory/web-utils';
import { SignInForm } from '@/app/(auth)/components/SignInForm';
import { getAnonymousRecoveryCookieName, resolveRecoverableAnonymousUser } from '@/lib/auth/anonymous-recovery';
import { shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { boundDesktopSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { desktopAuthReturnPath, desktopSignInRedirect } from '@/lib/auth/desktop-sign-in';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRuntimeForServer } from '@dory/shared/runtime';
// import { BubbleBackground } from '@/components/animate-ui/components/backgrounds/bubble';
import { HeroBackground } from '../components/bg';
import { RuntimeHint } from '../components/runtime-hint';
import { ModeToggle } from '@/components/mode-toggle';

export const dynamic = 'force-dynamic';

// const fontSans = localFont({
//     src: [
//         { path: '../../../public/fonts/lexend-400.ttf', weight: '400', style: 'normal' },
//     ],
//     variable: '--font-sans',
//     display: 'swap',
// });

// const fontSerif = localFont({
//     src: [
//         { path: '../../../public/fonts/newsreader-400.ttf', weight: '400', style: 'normal' },
//     ],
//     variable: '--font-serif',
//     display: 'swap',
// });

// const fontManrope = localFont({
//     src: [
//         { path: '../../../public/fonts/manrope-400.ttf', weight: '400', style: 'normal' },
//     ],
//     variable: '--font-manrope',
//     display: 'swap',
// });
export default async function SignInPage({ searchParams }: { searchParams: Promise<{ callbackURL?: string }> }) {
    const { callbackURL } = await searchParams;
    const runtime = getRuntimeForServer() ?? 'web';

    if (runtime === 'desktop') {
        const redirectTo = desktopSignInRedirect(boundDesktopSnapshot(await headers()), callbackURL);
        if (redirectTo) redirect(redirectTo);
        return <SignInShell runtime={runtime} callbackURL={desktopAuthReturnPath(callbackURL)} />;
    }

    const cookieStore = await cookies();
    const recoveryToken = cookieStore.get(getAnonymousRecoveryCookieName())?.value;
    const session = await getSessionFromRequest();
    const resumeAnonymousSession = shouldProxyAuthRequest() ? Boolean(recoveryToken) : Boolean(await resolveRecoverableAnonymousUser(recoveryToken));

    if (session) {
        redirect(callbackURL && callbackURL !== '/sign-in' ? callbackURL : '/');
    }

    return <SignInShell runtime={runtime} resumeAnonymousSession={resumeAnonymousSession} />;
}

function SignInShell({ runtime, resumeAnonymousSession, callbackURL }: { runtime: string; resumeAnonymousSession?: boolean; callbackURL?: string }) {
    return (
        <div
            className={cn(
                'bg-muted dark:bg-background relative flex flex-1 flex-col items-center justify-center gap-16 p-6 h-screen',
                // fontSans.variable,
                // fontSerif.variable,
                // fontManrope.variable,
            )}
        >
            <div className="absolute right-4 top-4 z-30 flex items-center gap-2">
                <ModeToggle />
                <RuntimeHint />
            </div>
            <div className="relative z-20 w-full max-w-[30rem]">
                {runtime === 'desktop' ? (
                    <SignInForm callbackURL={callbackURL} />
                ) : (
                    <SignInForm resumeAnonymousSession={resumeAnonymousSession} showDemoOption={runtime === 'web'} />
                )}
            </div>
            {/* <div className="absolute z-10 inset-0 h-full w-full bg-[#0f172a]">

            </div> */}
            <HeroBackground className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center" />
            {/* <BubbleBackground interactive={true} className="absolute z-10 inset-0 flex items-center justify-center" /> */}
        </div>
    );
}
