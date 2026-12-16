'use client';

import { useGuestAi } from '@/components/guest-ai';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { IconDotsVertical, IconLogin2, IconLogout } from '@tabler/icons-react';
import { ClipboardList, CloudOff } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, AvatarImage } from '@/registry/new-york-v4/ui/avatar';
import BoringAvatar from 'boring-avatars';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarTrigger, useSidebar } from '@/registry/new-york-v4/ui/sidebar';
import { signOut } from '@/lib/auth-client';
import { AuthLinkSheet } from '@/components/auth/auth-link-sheet';
import { User } from 'better-auth';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { isLocalUser } from '@/lib/auth/local-user';
import { useTeamPlan } from '@/components/team-plan-badge';
import { useOrganizationRoleLabel } from '@/lib/organization/use-role-label';
import { useCurrentOrganizationAccess } from '../organization-context';

export function NavUser({ user, organizationId, enterpriseLicense }: { user: User | null; organizationId: string; enterpriseLicense: boolean }) {
    const { isMobile, state } = useSidebar();
    const params = useParams<{ organization?: string }>();
    const pathname = usePathname();
    const router = useRouter();
    const searchParams = useSearchParams();
    const t = useTranslations('AppSidebar');
    const auth = useTranslations('Auth');
    const welcome = useTranslations('Welcome');
    const collapsed = state === 'collapsed';
    const [authSheetOpen, setAuthSheetOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [signingOut, setSigningOut] = useState(false);
    const isAnonymous = isAnonymousUser(user);
    const guestAi = useGuestAi();
    const aiText = useTranslations('GuestAi');
    const local = isLocalUser(user);

    const callbackURL = (() => {
        const query = searchParams?.toString();
        return query ? `${pathname}?${query}` : pathname || '/';
    })();

    const displayName = local ? 'Local User' : isAnonymous ? t('GuestSession.Name') : user?.name;
    const displaySubtitle = local ? auth('LocalWorkspace.Name') : isAnonymous ? t('GuestSession.Subtitle') : user?.email;
    const plan = useTeamPlan(organizationId, isAnonymous ? undefined : user?.id);
    const accessQuery = useCurrentOrganizationAccess();
    const access = accessQuery.isSuccess ? accessQuery.data : undefined;
    const formatRole = useOrganizationRoleLabel();
    const roleLabel = access?.role ? formatRole(access.role) : null;
    const canViewQueryAudit = access?.permissions.audit?.read;
    const canUseQueryAudit = enterpriseLicense || plan === 'pro';
    const organizationSlug = params.organization ?? pathname?.split('/').filter(Boolean)[0] ?? '';

    function handleSignIn() {
        setMenuOpen(false);
        setAuthSheetOpen(true);
    }

    function handleOpenQueryAudit() {
        if (!organizationSlug) return;
        setMenuOpen(false);
        router.push(`/${organizationSlug}/query-audit`);
    }

    async function handleSignOut() {
        setMenuOpen(false);
        setSigningOut(true);

        try {
            const res = await signOut();
            if (res.data?.success) {
                window.location.replace(local ? '/welcome' : '/sign-in');
                return;
            }
            toast.error(auth('SignIn.SignOutFailed'));
        } catch {
            toast.error(auth('SignIn.SignOutFailed'));
        } finally {
            setSigningOut(false);
        }
    }

    const renderMenuContent = () => (
        <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" side={isMobile ? 'bottom' : 'right'} align="end" sideOffset={4}>
            <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                    <Avatar className="h-8 w-8 rounded-lg">
                        <AvatarImage src={user?.image || ''} alt={displayName} />
                        <BoringAvatar size={32} name={displayName || ''} variant="beam" />
                    </Avatar>
                    <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                        <span className="min-w-0 truncate font-medium">{displayName}</span>
                        <span className="text-muted-foreground truncate text-xs">{displaySubtitle}</span>
                    </div>
                </div>
            </DropdownMenuLabel>
            {user && !isAnonymous && organizationSlug && roleLabel ? (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-muted-foreground text-xs">{roleLabel}</DropdownMenuLabel>
                </>
            ) : null}
            {isAnonymous && guestAi.guest && guestAi.enabled && (
                <DropdownMenuItem onSelect={guestAi.revoke}>
                    <CloudOff />
                    {aiText('revoke')}
                </DropdownMenuItem>
            )}
            {isAnonymous ? (
                <DropdownMenuItem
                    onSelect={() => {
                        handleSignIn();
                    }}
                >
                    <IconLogin2 />
                    {local ? welcome('SignIn') : t('GuestSession.SignIn')}
                </DropdownMenuItem>
            ) : null}
            {canViewQueryAudit && canUseQueryAudit && organizationSlug ? (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={handleOpenQueryAudit}>
                        <ClipboardList />
                        {t('QueryAudit')}
                    </DropdownMenuItem>
                </>
            ) : null}
            <DropdownMenuItem
                disabled={signingOut}
                onSelect={async () => {
                    await handleSignOut();
                }}
            >
                <IconLogout />
                {local ? auth('SignIn.BackToWelcome') : isAnonymous ? t('GuestSession.Exit') : t('LogOut')}
            </DropdownMenuItem>
        </DropdownMenuContent>
    );

    if (collapsed) {
        return (
            <>
                <div className="flex w-full flex-col items-center gap-2 px-2">
                    <div className="flex w-full justify-center">
                        <SidebarTrigger className="size-8 shrink-0" />
                    </div>
                    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                        <DropdownMenuTrigger asChild>
                            <SidebarMenuButton
                                size="lg"
                                aria-label={displayName}
                                className="w-full justify-center px-0 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                            >
                                <Avatar className="h-8 w-8 rounded-lg">
                                    <AvatarImage src={user?.image || ''} alt={displayName} />
                                    <BoringAvatar size={32} name={displayName || ''} variant="beam" />
                                </Avatar>
                                <div className="grid flex-1 text-left text-sm leading-tight">
                                    <span className="min-w-0 flex-1 truncate font-medium">{displayName}</span>
                                    {/* <span className="text-muted-foreground truncate text-xs">{user?.email}</span> */}
                                </div>
                                <IconDotsVertical className="ml-auto size-4" />
                            </SidebarMenuButton>
                        </DropdownMenuTrigger>
                        {renderMenuContent()}
                    </DropdownMenu>
                </div>
                <AuthLinkSheet open={authSheetOpen} onOpenChange={setAuthSheetOpen} callbackURL={callbackURL} />
            </>
        );
    }

    return (
        <>
            <SidebarMenu>
                <SidebarMenuItem>
                    <div className="flex w-full min-w-0 items-center gap-0.5">
                        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                            <DropdownMenuTrigger asChild>
                                <SidebarMenuButton
                                    size="lg"
                                    className="h-10 w-auto min-w-0 flex-1 basis-0 gap-1.5 px-1.5 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                                >
                                    <Avatar className="h-7 w-7 rounded-md">
                                        <AvatarImage src={user?.image || ''} alt={displayName} />
                                        <BoringAvatar size={28} name={displayName || ''} variant="beam" />
                                    </Avatar>
                                    <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                                        <div className="flex min-w-0 items-center gap-1">
                                            <span className="min-w-0 truncate font-medium">{displayName}</span>
                                        </div>
                                        {!isAnonymous && roleLabel && (
                                            <span className="truncate text-xs text-muted-foreground" title={roleLabel}>
                                                {roleLabel}
                                            </span>
                                        )}
                                    </div>
                                </SidebarMenuButton>
                            </DropdownMenuTrigger>
                            {renderMenuContent()}
                        </DropdownMenu>
                        <SidebarTrigger className="size-7 shrink-0 cursor-pointer" />
                    </div>
                </SidebarMenuItem>
            </SidebarMenu>
            <AuthLinkSheet open={authSheetOpen} onOpenChange={setAuthSheetOpen} callbackURL={callbackURL} />
        </>
    );
}
