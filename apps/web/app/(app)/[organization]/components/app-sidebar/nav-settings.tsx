'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTheme } from 'next-themes';
import { Moon, Settings, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/registry/new-york-v4/ui/sidebar';

export function SidebarThemeEntry() {
    const { resolvedTheme, setTheme } = useTheme();
    const t = useTranslations('DoryUI');

    const toggleTheme = React.useCallback(() => {
        setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
    }, [resolvedTheme, setTheme]);

    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                aria-label={t('ModeToggle.ToggleTheme')}
                tooltip={t('ModeToggle.ToggleTheme')}
                className="w-full justify-start group-data-[collapsible=icon]:justify-center"
                onClick={toggleTheme}
            >
                <span aria-hidden className="inline-flex size-4 shrink-0">
                    <Sun className="size-4 dark:hidden" />
                    <Moon className="hidden size-4 dark:block" />
                </span>
                <span>{t('ModeToggle.ToggleTheme')}</span>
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
            <SidebarMenuButton asChild tooltip={t('Title')} aria-label={t('Title')} className="w-full justify-start group-data-[collapsible=icon]:justify-center">
                <Link href={`/${organization}/settings/appearance`} onClick={() => setOpenMobile(false)}>
                    <Settings className="h-4 w-4 shrink-0" />
                    <span>{t('Title')}</span>
                </Link>
            </SidebarMenuButton>
        </SidebarMenuItem>
    );
}
