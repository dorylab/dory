'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import BoringAvatar from 'boring-avatars';

import { useSession } from '@/lib/auth-client';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { isLocalUser } from '@/lib/auth/local-user';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { Avatar, AvatarFallback, AvatarImage } from '@/registry/new-york-v4/ui/avatar';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { useGuestAi } from '@/components/guest-ai';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AuthLinkSheet } from '@/components/auth/auth-link-sheet';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';

import { SettingsRow } from './SettingsRow';

export function ProfilePanel() {
    const t = useTranslations();
    const pathname = usePathname();
    const [signInOpen, setSignInOpen] = useState(false);
    const { data: session, isPending, refetch } = useSession();
    const access = useCurrentOrganizationAccess();
    const ai = useGuestAi();
    const formatRole = useOrganizationRoleLabel();
    const user = session?.user;

    if (isPending) return <DelayedLoader variant="skeleton" />;
    if (!user) {
        return (
            <SettingsRow label={t('Common.error')}>
                <Button variant="outline" onClick={() => void refetch()}>
                    {t('Common.refresh')}
                </Button>
            </SettingsRow>
        );
    }

    const local = isLocalUser(user);
    const guest = isAnonymousUser(user);
    const name = local ? 'Local User' : guest ? t('AppSidebar.GuestSession.Name') : user.name;
    const subtitle = local ? t('Auth.LocalWorkspace.Name') : guest ? t('AppSidebar.GuestSession.Subtitle') : user.email;
    const role = access.isSuccess && access.data.userId === user.id ? access.data.role : null;

    return (
        <div className="space-y-6">
            <div className="flex items-center gap-4">
                <Avatar className="size-12" aria-hidden>
                    <AvatarImage src={user.image || undefined} alt="" />
                    <AvatarFallback>
                        <BoringAvatar size={48} name={name} variant="beam" />
                    </AvatarFallback>
                </Avatar>
                <div className="min-w-0 break-words">
                    <div className="font-medium">{name}</div>
                    <div className="text-sm text-muted-foreground">{subtitle}</div>
                </div>
            </div>
            {ai.desktop && (
                <SettingsRow label={t('GuestAi.setting')} description={t('GuestAi.settingDescription')}>
                    <Switch aria-label={t('GuestAi.setting')} checked={ai.enabled} disabled={ai.busy} onCheckedChange={checked => (checked ? ai.enable() : ai.revoke())} />
                </SettingsRow>
            )}
            {guest ? (
                <>
                    <SettingsRow label={t('Welcome.HaveAccount')} description={t(local ? 'Auth.SignIn.SwitchDescription' : 'Chatbot.AuthRequired.WorkspaceNotice')}>
                        <Button onClick={() => setSignInOpen(true)}>{t(local ? 'Welcome.SignIn' : 'AppSidebar.GuestSession.SignIn')}</Button>
                    </SettingsRow>
                    <AuthLinkSheet open={signInOpen} onOpenChange={setSignInOpen} callbackURL={pathname} />
                </>
            ) : role ? (
                <SettingsRow label={t('OrganizationSettings.Management.Role')}>
                    <span className="text-sm">{formatRole(role)}</span>
                </SettingsRow>
            ) : null}
        </div>
    );
}
