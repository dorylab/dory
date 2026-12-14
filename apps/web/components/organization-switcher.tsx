'use client';

import * as React from 'react';
import { Building2, ChevronsUpDown, Plus, Settings } from 'lucide-react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuTrigger,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/registry/new-york-v4/ui/sidebar';
import { listOrganizations, setActiveOrganization } from '@/lib/organization/api';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSession } from '@/lib/auth-client';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { DelayedLoader } from '@/components/ui/delayed-loader';

function replaceOrganizationInPath(pathname: string, currentSlug: string | undefined, nextSlug: string) {
    if (!currentSlug) {
        return `/${nextSlug}`;
    }

    const segments = pathname.split('/').filter(Boolean);
    if (!segments.length) {
        return `/${nextSlug}`;
    }

    segments[0] = nextSlug;
    return `/${segments.join('/')}`;
}

export function OrganizationSwitcher() {
    const { isMobile } = useSidebar();
    const t = useTranslations('TeamNavigation');
    const sidebar = useTranslations('AppSidebar');
    const { data: session } = useSession();
    const router = useRouter();
    const pathname = usePathname();
    const params = useParams<{ organization?: string }>();
    const currentOrganizationSlug = params.organization;
    const [submitting, setSubmitting] = React.useState<string | null>(null);
    const organizationsQuery = useQuery({
        queryKey: ['organization-list'],
        queryFn: listOrganizations,
    });

    const organizations = organizationsQuery.data ?? [];
    const activeOrganization = organizations.find(org => org.slug === currentOrganizationSlug || org.id === currentOrganizationSlug) ?? organizations[0];

    if (!activeOrganization) {
        return null;
    }

    const handleSwitch = async (organizationId: string, slug: string) => {
        try {
            setSubmitting(organizationId);
            await setActiveOrganization({ organizationId });
            router.push(replaceOrganizationInPath(pathname, currentOrganizationSlug, slug));
            router.refresh();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : t('SwitchFailed'));
        } finally {
            setSubmitting(null);
        }
    };

    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
                            <div className="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-lg">
                                <Building2 className="size-4" />
                            </div>
                            <div className="grid flex-1 text-left text-sm leading-tight">
                                <span className="truncate font-semibold">{activeOrganization.name}</span>
                                <span className="truncate text-xs">{activeOrganization.slug}</span>
                            </div>
                            {organizationsQuery.isLoading || submitting ? <DelayedLoader variant="inline" className="ml-auto size-4" /> : <ChevronsUpDown className="ml-auto" />}
                        </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" align="start" side={isMobile ? 'bottom' : 'right'} sideOffset={4}>
                        <DropdownMenuLabel className="text-muted-foreground text-xs">{sidebar('SwitchOrganization')}</DropdownMenuLabel>
                        {organizations.map((organization, index) => (
                            <DropdownMenuItem key={organization.id} onClick={() => void handleSwitch(organization.id, organization.slug)} className="gap-2 p-2">
                                <div className="flex size-6 items-center justify-center rounded-xs border">
                                    <Building2 className="size-4 shrink-0" />
                                </div>
                                {organization.name}
                                <DropdownMenuShortcut>⌘{index + 1}</DropdownMenuShortcut>
                            </DropdownMenuItem>
                        ))}
                        <DropdownMenuSeparator />
                        {session?.user && !isAnonymousUser(session.user) && (
                            <DropdownMenuItem className="gap-2 p-2" asChild>
                                <Link href="/create-organization">
                                    <Plus className="size-4" />
                                    {t('Create')}
                                </Link>
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuItem className="gap-2 p-2" asChild>
                            <Link href={`/${activeOrganization.slug}/settings/organization`}>
                                <div className="bg-background flex size-6 items-center justify-center rounded-md border">
                                    <Settings className="size-4" />
                                </div>
                                <div className="text-muted-foreground font-medium">{sidebar('OrganizationSetting')}</div>
                            </Link>
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
