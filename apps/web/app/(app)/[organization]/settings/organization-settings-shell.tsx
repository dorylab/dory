'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSelectedLayoutSegment } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Bot, Building2, Cable, Code, CreditCard, Database, HardDrive, Info, Palette, Search, ShieldCheck, SquareTerminal, Users, type LucideIcon } from 'lucide-react';

import { isDesktopRuntime } from '@dory/shared/runtime';
import { hasCapability, type OrganizationCapability } from '@dory/shared/types/organization';
import { cn } from '@dory/web-utils';
import { getOrganizationAccess } from '@/lib/organization/api';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { SidebarTrigger } from '@/registry/new-york-v4/ui/sidebar';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useOrganizationId } from '../components/organization-context';

type Section = {
    slug: string;
    label: string;
    icon: LucideIcon;
    group: 'App' | 'Workspace' | 'About';
    capability?: OrganizationCapability;
};

const sections: Section[] = [
    { slug: 'appearance', label: 'Appearance', icon: Palette, group: 'App' },
    { slug: 'editor', label: 'Editor', icon: Code, group: 'App' },
    { slug: 'data', label: 'Data', icon: Database, group: 'App' },
    { slug: 'agent-access', label: 'AgentAccess', icon: Cable, group: 'App' },
    { slug: 'cli', label: 'DoryCli', icon: SquareTerminal, group: 'App' },
    { slug: 'organization', label: 'Organization', icon: Building2, group: 'Workspace', capability: 'organization.read' },
    { slug: 'members', label: 'members', icon: Users, group: 'Workspace' },
    { slug: 'roles', label: 'roles', icon: ShieldCheck, group: 'Workspace', capability: 'ac.read' },
    { slug: 'ai', label: 'Ai', icon: Bot, group: 'Workspace', capability: 'aiSettings.manage' },
    { slug: 'storage', label: 'Storage', icon: HardDrive, group: 'Workspace', capability: 'organization.read' },
    { slug: 'billing', label: 'Billing', icon: CreditCard, group: 'Workspace' },
    { slug: 'about', label: 'About', icon: Info, group: 'About' },
];
const groups = ['App', 'Workspace', 'About'] as const;

export function OrganizationSettingsShell({ userId, guest, showBilling, children }: { userId: string; guest: boolean; showBilling: boolean; children: ReactNode }) {
    const t = useTranslations('DoryUI.Settings');
    const { organization } = useParams<{ organization: string }>();
    const organizationId = useOrganizationId();
    const segment = useSelectedLayoutSegment();
    const router = useRouter();
    const [search, setSearch] = useState('');
    const access = useQuery({
        queryKey: ['organization-access', organizationId, userId],
        queryFn: () => getOrganizationAccess(organizationId),
        enabled: Boolean(userId),
        retry: false,
    });
    const member = access.data?.isMember && access.data.organizationId === organizationId && access.data.userId === userId;
    const active = sections.find(item => item.slug === segment);
    const localUser = guest && isDesktopRuntime() && Boolean(userId);
    const visible = sections.filter(section => {
        if (isDesktopRuntime() && ['organization', 'members', 'roles'].includes(section.slug)) return false;
        if (section.group === 'Workspace' && !member) return false;
        if (section.group === 'Workspace' && guest && !(localUser && ['ai', 'storage'].includes(section.slug))) return false;
        if (section.slug === 'billing' && !showBilling) return false;
        return !section.capability || (member && access.data && hasCapability(access.data.permissions, section.capability));
    });
    const label = (section: Section) => t(`Categories.${section.label}.Label`);
    const href = (slug: string) => `/${organization}/settings/${slug}`;
    const matches = visible.filter(section => label(section).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
    const pending = (!guest || localUser) && access.isPending && (active?.capability || active?.group === 'Workspace');
    const allowed = active && visible.includes(active);
    const wide = segment === 'members' || segment === 'roles';

    return (
        <div className="flex h-full min-h-0 flex-col bg-background md:flex-row">
            <aside className="hidden w-56 shrink-0 flex-col border-x bg-sidebar md:flex lg:w-64">
                <div className="space-y-4 px-4 pb-3 pt-7">
                    <div className="text-lg font-semibold tracking-tight">{t('Title')}</div>
                    <div className="relative">
                        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            type="search"
                            aria-label={t('SearchPlaceholder')}
                            placeholder={t('SearchPlaceholder')}
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            className="h-9 pl-9"
                        />
                    </div>
                </div>
                <nav aria-label={t('Title')} className="min-h-0 space-y-5 overflow-y-auto px-3 pb-6">
                    {groups.map(group => {
                        const items = matches.filter(item => item.group === group);
                        if (!items.length) return null;
                        return (
                            <div key={group}>
                                <div className="px-3 py-2 text-xs font-medium text-muted-foreground">{t(`Groups.${group}`)}</div>
                                {items.map(item => (
                                    <Link
                                        key={item.slug}
                                        href={href(item.slug)}
                                        aria-current={item === active ? 'page' : undefined}
                                        className={cn(
                                            'flex items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring',
                                            item === active && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
                                        )}
                                    >
                                        <item.icon aria-hidden className="size-4 shrink-0" />
                                        {label(item)}
                                    </Link>
                                ))}
                            </div>
                        );
                    })}
                    {matches.length === 0 && (
                        <p role="status" className="px-3 text-sm text-muted-foreground">
                            {t('NoMatches')}
                        </p>
                    )}
                </nav>
            </aside>
            <div className="flex items-center gap-3 border-b px-3 py-2 md:hidden">
                <SidebarTrigger />
                <Select value={allowed ? active.slug : ''} onValueChange={slug => router.push(href(slug))}>
                    <SelectTrigger aria-label={t('Title')} className="flex-1">
                        <SelectValue placeholder={t('Title')} />
                    </SelectTrigger>
                    <SelectContent>
                        {groups.map(group => {
                            const items = visible.filter(item => item.group === group);
                            return (
                                items.length > 0 && (
                                    <SelectGroup key={group}>
                                        <SelectLabel>{t(`Groups.${group}`)}</SelectLabel>
                                        {items.map(item => (
                                            <SelectItem key={item.slug} value={item.slug}>
                                                {label(item)}
                                            </SelectItem>
                                        ))}
                                    </SelectGroup>
                                )
                            );
                        })}
                    </SelectContent>
                </Select>
            </div>
            <section key={segment} className="min-h-0 min-w-0 flex-1 overflow-auto">
                <div className={cn('mx-auto w-full space-y-7 px-5 py-8 md:px-8 md:py-12 lg:px-12', wide ? 'max-w-7xl' : 'max-w-4xl')}>
                    {active && <h1 className="text-2xl font-semibold tracking-tight">{label(active)}</h1>}
                    {allowed ? (
                        children
                    ) : active ? (
                        <p role="status" className="text-sm text-muted-foreground">
                            {pending ? <DelayedLoader /> : t('AccessDenied')}
                        </p>
                    ) : (
                        children
                    )}
                </div>
            </section>
        </div>
    );
}
