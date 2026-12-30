import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { getDBService } from '@dory/database';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { z } from 'zod';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { challengeFor } from '@/lib/server/report-sharing/protocol';
import QueryClientWrapper from '@/components/@dory/ui/query-client-wrapper/query-client-wrapper';
import { AuthorizeShareService } from './page.client';

export const metadata = { referrer: 'no-referrer', robots: { index: false, follow: false } } as const;

export default async function ShareAuthorization({ searchParams }: { searchParams: Promise<{ requestId?: string }> }) {
    const request = z
        .string()
        .uuid()
        .safeParse((await searchParams).requestId);
    if (getRuntimeForServer() === 'desktop' || !request.success) notFound();
    const id = request.data;
    const session = await getSessionFromRequest();
    if (!session) redirect('/sign-in?callbackURL=' + encodeURIComponent('/report-sharing/authorize?requestId=' + id));
    const t = await getTranslations('ShareConnection');
    const db = await getDBService();
    const pending = await db.reportShares.devices.request(id);
    const userId = session.user.id;
    const available = pending?.status === 'pending' && pending.expiresAt.getTime() > Date.now();
    const anonymous = isAnonymousUser(session.user);
    const memberships = available && !anonymous ? await db.organizations.listByUser(userId) : [];
    const choices = await Promise.all(
        memberships
            .filter(row => !row.status || row.status === 'active')
            .map(async row => {
                const organization = await db.organizations.getOrganizationBySlugOrId(row.organizationId);
                return organization?.id === row.organizationId ? [{ id: organization.id, label: organization.name + ' (' + organization.slug + ')' }] : [];
            }),
    );
    const organizations = choices.flat();
    const current = resolveCurrentOrganizationId(session);
    return (
        <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
            <section className="w-full max-w-lg space-y-5 rounded-xl border bg-card p-6">
                <h1 className="text-xl font-semibold tracking-tight">{t('Authorize')}</h1>
                <div className="break-words text-sm text-muted-foreground">
                    {(await headers()).get('host')} · {session.user.email ?? session.user.name}
                </div>
                {!available ? (
                    <p>{t('EXPIRED')}</p>
                ) : anonymous || !organizations.length ? (
                    <p>{t('AccountRequired')}</p>
                ) : (
                    <QueryClientWrapper>
                        <AuthorizeShareService
                            id={id}
                            session={challengeFor(id + ':' + session.session.id)}
                            organizations={organizations}
                            initial={organizations.find(row => row.id === current)?.id ?? organizations[0].id}
                        />
                    </QueryClientWrapper>
                )}
            </section>
        </main>
    );
}
