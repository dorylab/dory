'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSelectedLayoutSegment } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
    Bot,
    Building2,
    Cable,
    CircleUserRound,
    Code,
    CreditCard,
    Database,
    HardDrive,
    Info,
    Keyboard,
    Palette,
    Search,
    Share2,
    ShieldCheck,
    SquareTerminal,
    Users,
    type LucideIcon,
} from 'lucide-react';

import { isDesktopRuntime } from '@dory/shared/runtime';
import { hasCapability, type OrganizationCapability } from '@dory/shared/types/organization';
import { cn } from '@dory/web-utils';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { SidebarTrigger } from '@/registry/new-york-v4/ui/sidebar';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useCurrentOrganizationAccess } from '../components/organization-context';
import { useSettingsModal } from './settings-viewport';

const groups = ['Personal', 'Workspace', 'Developer', 'Dory'] as const;

type Section = {
    slug: string;
    label: string;
    icon: LucideIcon;
    group: (typeof groups)[number];
    capability?: OrganizationCapability;
    directory?: boolean;
};

const sections: Section[] = [
    { slug: 'profile', label: 'Profile', icon: CircleUserRound, group: 'Personal' },
    { slug: 'sharing', label: 'ShareConnection', icon: Share2, group: 'Personal' },
    { slug: 'appearance', label: 'Appearance', icon: Palette, group: 'Personal' },
    { slug: 'editor', label: 'Editor', icon: Code, group: 'Personal' },
    { slug: 'data', label: 'Data', icon: Database, group: 'Personal' },
    { slug: 'shortcuts', label: 'Shortcuts', icon: Keyboard, group: 'Personal' },
    { slug: 'organization', label: 'Organization', icon: Building2, group: 'Workspace', capability: 'organization.read' },
    { slug: 'ai', label: 'Ai', icon: Bot, group: 'Workspace', capability: 'aiSettings.manage' },
    { slug: 'storage', label: 'Storage', icon: HardDrive, group: 'Workspace', capability: 'organization.read' },
    { slug: 'members', label: 'members', icon: Users, group: 'Workspace', directory: true },
    { slug: 'roles', label: 'roles', icon: ShieldCheck, group: 'Workspace', directory: true, capability: 'ac.read' },
    { slug: 'agent-access', label: 'AgentAccess', icon: Cable, group: 'Developer' },
    { slug: 'skills', label: 'Skills', icon: SquareTerminal, group: 'Developer' },
    { slug: 'external-mcp', label: 'ExternalMcp', icon: Cable, group: 'Developer' },
    { slug: 'cli', label: 'DoryCli', icon: SquareTerminal, group: 'Developer' },
    { slug: 'billing', label: 'Billing', icon: CreditCard, group: 'Dory' },
    { slug: 'about', label: 'About', icon: Info, group: 'Dory' },
];

export function OrganizationSettingsShell({ guest, showBilling, children }: { guest: boolean; showBilling: boolean; children: ReactNode }) {
    const t = useTranslations('DoryUI.Settings');
    const sharing = useTranslations('ShareConnection');
    const extensions = useTranslations('UserExtensions');
    const { organization } = useParams<{ organization: string }>();
    const segment = useSelectedLayoutSegment();
    const router = useRouter();
    const modal = useSettingsModal();
    const [search, setSearch] = useState('');
    const access = useCurrentOrganizationAccess();
    const member = access.isSuccess ? access.data : undefined;
    const desktop = isDesktopRuntime();
    const active = sections.find(item => item.slug === segment);
    const visible = sections.filter(section => {
        if (section.slug === 'sharing') return desktop;
        if (section.slug === 'billing') return showBilling && member && !guest;
        if (section.group !== 'Workspace') return true;
        if (!member || (desktop && section.directory)) return false;
        if (guest && !(desktop && member.source === 'local')) return false;
        return !section.capability || hasCapability(member.permissions, section.capability);
    });
    const label = (section: Section) =>
        section.slug === 'sharing'
            ? sharing('Title')
            : section.label === 'Skills' || section.label === 'ExternalMcp'
              ? extensions(section.label)
              : t(`Categories.${section.label}.Label`);
    const href = (slug: string) => `/${organization}/settings/${slug}`;
    const general = visible.find(section => section.slug === 'organization');
    const navigation = visible.filter(section => !section.directory || !general);
    const selected = active?.directory && general ? general : active;
    const query = search.trim().toLocaleLowerCase();
    const matches = query ? visible.filter(section => label(section).toLocaleLowerCase().includes(query)) : navigation;
    const highlighted = query ? active : selected;
    const pending = access.isPending && (active?.group === 'Workspace' || segment === 'billing');
    const allowed = active && visible.includes(active);
    const related = active?.directory || segment === 'organization' ? visible.filter(section => (section === general || section.directory) && section !== active) : [];

    return (
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background md:flex-row">
            <aside className={cn('hidden w-56 shrink-0 flex-col border-r bg-sidebar md:flex', modal ? 'lg:w-[280px]' : 'border-l lg:w-64')}>
                <div className={cn('space-y-3 px-4 pb-3', modal ? 'pt-5' : 'pt-7')}>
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
                <nav aria-label={t('Title')} className={cn('min-h-0 overflow-y-auto px-3 pb-4', modal ? 'space-y-2' : 'space-y-5')}>
                    {groups.map(group => {
                        const items = matches.filter(item => item.group === group);
                        if (!items.length) return null;
                        return (
                            <div key={group}>
                                <div className="px-3 py-1.5 text-xs font-medium text-muted-foreground">{t(`Groups.${group}`)}</div>
                                {items.map(item => (
                                    <Link
                                        key={item.slug}
                                        href={href(item.slug)}
                                        replace={modal}
                                        scroll={!modal}
                                        aria-current={item === highlighted ? 'page' : undefined}
                                        className={cn(
                                            'flex items-center gap-3 rounded-md px-3 text-sm hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring',
                                            modal ? 'py-1.5' : 'py-2',
                                            item === highlighted && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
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
            <div className={cn('flex items-center gap-3 border-b px-3 py-2 md:hidden', modal && 'pr-20')}>
                {!modal && <SidebarTrigger />}
                <Select
                    value={selected && navigation.includes(selected) ? selected.slug : ''}
                    onValueChange={slug => (modal ? router.replace(href(slug), { scroll: false }) : router.push(href(slug)))}
                >
                    <SelectTrigger aria-label={t('Title')} className="min-w-0 flex-1">
                        <SelectValue placeholder={t('Title')} />
                    </SelectTrigger>
                    <SelectContent>
                        {groups.map(group => {
                            const items = navigation.filter(item => item.group === group);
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
            <section key={segment} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
                <div className={cn('mx-auto w-full', active?.directory ? 'max-w-7xl' : 'max-w-4xl', modal ? 'px-5 pb-6 md:px-8' : 'px-5 pb-8 md:px-8 md:pb-12 lg:px-12')}>
                    {active && (
                        <div className={cn('flex flex-wrap items-center justify-between gap-3 bg-background', modal ? 'sticky top-0 z-10 py-5 md:pr-16' : 'pb-7 pt-8 md:pt-12')}>
                            <h1 className={cn('font-semibold tracking-tight', modal ? 'text-xl' : 'text-2xl')}>{label(active)}</h1>
                            {related.length > 0 && (
                                <div className="flex gap-1">
                                    {related.map(item => (
                                        <Button key={item.slug} variant="ghost" size="sm" asChild>
                                            <Link href={href(item.slug)} replace={modal} scroll={!modal}>
                                                <item.icon aria-hidden />
                                                {label(item)}
                                            </Link>
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                    {allowed || !active ? (
                        children
                    ) : pending ? (
                        <DelayedLoader />
                    ) : (
                        <p role="status" className="text-sm text-muted-foreground">
                            {t('AccessDenied')}
                        </p>
                    )}
                </div>
            </section>
        </div>
    );
}
