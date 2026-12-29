'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/registry/new-york-v4/ui/card';
import { acceptInvitation, getInvitation, listUserInvitations, rejectInvitation, type OrganizationInvitation } from '@/lib/organization/api';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { DelayedLoader } from '@/components/ui/delayed-loader';

export default function AcceptInvitationClient({ invitationId, emailVerified }: { invitationId?: string; emailVerified: boolean }) {
    const t = useTranslations('TeamNavigation');
    const common = useTranslations('Common');
    const roleLabel = useOrganizationRoleLabel();
    const enabled = emailVerified || Boolean(invitationId);
    const invitations = useQuery({
        queryKey: ['organization-user-invitations', invitationId],
        enabled,
        retry: false,
        queryFn: async () =>
            invitationId
                ? [await getInvitation(invitationId)]
                : (await listUserInvitations()).filter(item => item.status === 'pending' && new Date(item.expiresAt).getTime() > Date.now()),
    });
    const decision = useMutation({
        mutationFn: async ({ invitation, accept }: { invitation: OrganizationInvitation; accept: boolean }) => {
            if (accept) {
                const { member } = await acceptInvitation({ invitationId: invitation.id });
                window.location.assign('/' + encodeURIComponent(invitation.organizationSlug || member.organizationId));
            } else {
                await rejectInvitation({ invitationId: invitation.id });
                window.location.assign('/');
            }
        },
    });

    return (
        <main className="mx-auto flex min-h-[70vh] max-w-xl items-center px-6 py-12">
            <Card className="w-full">
                <CardHeader>
                    <CardTitle>{t('Invitations')}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                    {!enabled ? (
                        <p>{t('CheckEmail')}</p>
                    ) : invitations.isPending ? (
                        <DelayedLoader label={common('loading')} />
                    ) : invitations.isError ? (
                        <p role="alert">{invitationId ? t('InvalidInvitation') : invitations.error.message}</p>
                    ) : invitations.data?.length ? (
                        invitations.data.map(item => (
                            <section key={item.id} className="space-y-3 rounded-md border p-4">
                                <p>{t('InviteAs', { organization: item.organizationName ?? item.organizationId, role: roleLabel(item.role) })}</p>
                                <div className="flex gap-2">
                                    <Button disabled={decision.isPending} onClick={() => decision.mutate({ invitation: item, accept: true })}>
                                        {t('Accept')}
                                    </Button>
                                    <Button variant="outline" disabled={decision.isPending} onClick={() => decision.mutate({ invitation: item, accept: false })}>
                                        {t('Decline')}
                                    </Button>
                                </div>
                            </section>
                        ))
                    ) : (
                        <p>{t('NoInvitations')}</p>
                    )}
                    {decision.isError && <p role="alert">{decision.error.message}</p>}
                    <div className="flex gap-3">
                        {invitationId && (
                            <Link href="/" className={buttonVariants({ variant: 'outline' })}>
                                {common('backToHome')}
                            </Link>
                        )}
                        <Link href="/create-organization" className={buttonVariants({ variant: 'outline' })}>
                            {t('Create')}
                        </Link>
                    </div>
                </CardContent>
            </Card>
        </main>
    );
}
