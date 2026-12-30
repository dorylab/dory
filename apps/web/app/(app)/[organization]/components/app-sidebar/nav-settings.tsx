'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { Settings } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { isAppCenterPath } from '@/lib/apps/navigation';
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/registry/new-york-v4/ui/sidebar';

export function SidebarAppCenterEntry({ href }: { href: string }) {
    const t = useTranslations('AppCenter');
    const pathname = usePathname();
    const { setOpenMobile } = useSidebar();
    const active = isAppCenterPath(pathname, href);

    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                render={<Link href={href} prefetch={false} aria-current={active ? 'page' : undefined} onClick={() => setOpenMobile(false)} />}
                tooltip={t('title')}
                aria-label={t('title')}
                isActive={active}
                className="data-active:bg-sidebar-primary data-active:text-sidebar-primary-foreground data-active:hover:bg-sidebar-primary-hover data-active:hover:text-sidebar-primary-foreground data-active:active:bg-sidebar-primary-hover data-active:active:text-sidebar-primary-foreground"
            >
                <svg viewBox="0 0 16 16" aria-hidden="true" className={active ? 'stroke-sidebar-primary-foreground' : undefined} strokeWidth="0.75">
                    <rect x="0.75" y="1.25" width="6.25" height="6.25" rx="1.6" className="fill-blue-500" />
                    <rect x="9" y="1" width="6" height="6" rx="1.6" transform="rotate(12 12 4)" className="fill-orange-500" />
                    <rect x="0.75" y="9" width="6.25" height="6.25" rx="1.6" className="fill-emerald-500" />
                    <rect x="8.5" y="9" width="6.25" height="6.25" rx="1.6" className="fill-violet-500" />
                </svg>
                <span>{t('title')}</span>
            </SidebarMenuButton>
        </SidebarMenuItem>
    );
}

export function SidebarSettingsEntry() {
    const t = useTranslations('DoryUI.Settings');
    const { organization } = useParams<{ organization: string }>();
    const { setOpenMobile } = useSidebar();
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                render={<Link href={`/${organization}/settings/appearance`} scroll={false} aria-haspopup="dialog" onClick={() => setOpenMobile(false)} />}
                tooltip={t('Title')}
                aria-label={t('Title')}
                className="w-full justify-start group-data-[collapsible=icon]:justify-center"
            >
                <Settings className="h-4 w-4 shrink-0" />
                <span>{t('Title')}</span>
            </SidebarMenuButton>
        </SidebarMenuItem>
    );
}
