'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Info, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { AppCard, Installation } from '@/components/app-center/app-card';
import { useAppCatalog } from '@/components/app-center/use-app-catalog';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { datasourceListings, type AppListing } from '@/lib/apps/catalog';
import { useAppError, useApps } from '@/lib/apps/client';
import { useAppsEnabled } from '@/lib/apps/transport';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { cn } from '@dory/web-utils';

import { fileFormats, type FileFormat } from './file-formats';
import { FileTypeIcon } from './file-type-icon';
import { DatabaseTypeIcon } from './database-type-icon';
import { CONNECTION_TYPE_OPTIONS, type SupportedConnectionDriver } from './forms/connection/drivers';

export type DatabaseChoice = { type: SupportedConnectionDriver } | { appId: string };

type PickerProps = {
    current?: DatabaseChoice;
    onOpenFiles: (format: FileFormat) => void;
    onPick: (choice: DatabaseChoice) => void;
    search: string;
    setSearch: (value: string) => void;
    installableOnly: boolean;
    setInstallableOnly: (value: boolean) => void;
};

const gridClass = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,11.5rem),1fr))] gap-2.5';

type Option = { label: string; choice: DatabaseChoice; item?: AppListing };
type InstallIntent = { id: string; scope: string; pickAfterInstall: boolean; accepted?: boolean };

export default function DatabasePicker({ current, onPick, onOpenFiles, search, setSearch, installableOnly, setInstallableOnly }: PickerProps) {
    const t = useTranslations('Connections.ConnectionContent');
    const empty = useTranslations('Connections.Empty');
    const filesLabel = empty('openFiles');
    const appsT = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const enabled = useAppsEnabled();
    const apps = useApps();
    const { access, scope, listings, actions, refreshing, mediaLoading, failure, retry, manage } = useAppCatalog(apps, enabled);
    const snapshot = enabled && access.isSuccess ? apps.data : undefined;
    const permissions = access.data?.permissions;
    const canManage = snapshot?.capabilities?.canManageApps ?? permissions?.workspace.write;
    const canCreate = Boolean(snapshot && permissions?.connection.create && permissions.data.read && snapshot.capabilities?.canBindDirectory !== false);
    const [detail, setDetail] = useState<string>();
    const back = useRef<HTMLButtonElement>(null);
    const [intent, setIntent] = useState<InstallIntent>();
    const [started, setStarted] = useState(false);
    const job = snapshot?.jobs?.find(job => job.appId === intent?.id);
    const input = useRef<HTMLInputElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const scopeKey = JSON.stringify(scope);

    // A completed Web request only starts the host job. The picker owns the intent,
    // so leaving this step never lets a late response replace the user's new choice.
    useEffect(() => {
        if (!intent) return;
        if (intent.scope !== scopeKey || !canCreate || !canManage) {
            setIntent(undefined);
            return;
        }
        if (job) {
            setStarted(true);
            return;
        }
        if (!intent.accepted) return;
        if (actions(intent.id).error || apps.isError) {
            setIntent(undefined);
        } else if (snapshot?.installed.some(app => app.enabled && app.manifest.type === 'datasource' && app.manifest.id === intent.id)) {
            setIntent(undefined);
            if (intent.pickAfterInstall) onPick({ appId: intent.id });
        }
    }, [intent, job, scopeKey, canCreate, canManage, snapshot, actions, apps.isError, onPick]);

    useEffect(() => {
        if (detail) back.current?.focus();
        else input.current?.focus();
    }, [detail]);

    const sources = snapshot ? datasourceListings(listings) : [];
    const query = search.trim().toLowerCase();
    const matches = (...terms: string[]) => terms.some(term => term.toLowerCase().includes(query));
    const available: Option[] = CONNECTION_TYPE_OPTIONS.filter(({ value, label }) => matches(value, label)).map(({ value, label }) => ({ label, choice: { type: value } }));
    const other: AppListing[] = [];
    for (const { item, label, driverId, appName } of sources) {
        if (!matches(label, driverId, appName)) continue;
        if (item.installed?.enabled && canCreate && !snapshot?.jobs?.some(job => job.appId === item.id)) {
            available.push({ item, label, choice: { appId: item.id } });
        } else if (!installableOnly || (!item.installed && !item.driverConflict)) {
            other.push(item);
        }
    }
    available.sort((a, b) => a.label.localeCompare(b.label));
    const duplicateLabels = new Set(available.filter(({ label }, i) => i > 0 && available[i - 1].label === label).map(({ label }) => label));
    const formats = fileFormats.filter(({ id, label, extensions }) =>
        matches(label, id === 'json' ? 'JSON Lines' : '', filesLabel, 'Open Files', ...extensions.map(ext => '.' + ext)),
    );
    const showAvailable = (!enabled || !installableOnly) && (available.length > 0 || formats.length > 0);
    const selected = sources.find(({ item }) => item.id === detail)?.item;
    const showFilters = enabled && sources.some(({ item }) => !item.installed && !item.driverConflict);

    function cancelInstall(id: string) {
        setIntent(current => (current?.id === id ? undefined : current));
        actions(id).run('cancel');
    }

    function renderApp(item: AppListing, expanded = false) {
        if (!snapshot) return null;
        const id = item.id;
        const controls = actions(id);
        return (
            <AppCard
                key={id}
                apps={snapshot}
                mediaLoading={mediaLoading}
                item={item}
                showDetails={expanded ? undefined : () => setDetail(id)}
                onPick={appId => onPick({ appId })}
                pending={controls.pending}
                error={controls.error}
                run={action => {
                    if (action === 'install') {
                        const target = { id, scope: scopeKey, pickAfterInstall: expanded };
                        setStarted(false);
                        setIntent(target);
                        void manage({ action, id }).then(
                            () => setIntent(current => (current === target ? { ...target, accepted: true } : current)),
                            () => setIntent(current => (current === target ? undefined : current)),
                        );
                    } else if (action === 'cancel') {
                        cancelInstall(id);
                    }
                }}
            />
        );
    }

    if (selected) {
        return (
            <div className="h-full min-h-0 space-y-4 overflow-auto p-5">
                <Button ref={back} type="button" variant="ghost" size="sm" data-testid="app-back" onClick={() => setDetail(undefined)}>
                    <ArrowLeft />
                    {appsT('back')}
                </Button>
                {renderApp(selected, true)}
            </div>
        );
    }

    const installing = intent && sources.find(({ item }) => item.id === intent.id);
    const pending = intent && actions(intent.id).pending;

    return (
        <div className="flex h-full min-h-0 flex-col" data-testid="database-picker">
            <div className="flex shrink-0 flex-wrap items-center gap-3 px-5 pt-5">
                <div className="relative min-w-0 flex-1 basis-60">
                    <Search aria-hidden className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        ref={input}
                        type="search"
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('Search Databases')}
                        placeholder={t('Search Databases')}
                        value={search}
                        className="pl-9"
                        onChange={event => {
                            setSearch(event.target.value);
                            viewport.current?.scrollTo(0, 0);
                        }}
                    />
                </div>
                {(showFilters || (enabled && installableOnly)) && (
                    <Tabs
                        value={installableOnly ? 'install' : 'all'}
                        onValueChange={value => {
                            setInstallableOnly(value === 'install');
                            viewport.current?.scrollTo(0, 0);
                        }}
                    >
                        <TabsList aria-label={t('Select Database Type')}>
                            <TabsTrigger value="all">{t('All Databases')}</TabsTrigger>
                            <TabsTrigger value="install">{t(canManage ? 'Installable' : 'Needs Installation')}</TabsTrigger>
                        </TabsList>
                    </Tabs>
                )}
            </div>
            <div ref={viewport} className="min-h-0 space-y-5 overflow-y-auto p-5">
                {(showAvailable || other.length > 0) && (
                    <div className={gridClass}>
                        {showAvailable &&
                            available.map(({ label, choice, item }) => {
                                const builtin = 'type' in choice;
                                const active = current && (builtin ? 'type' in current && current.type === choice.type : 'appId' in current && current.appId === choice.appId);
                                const source = item && duplicateLabels.has(label) ? item.installed?.manifest.name : undefined;
                                const key = builtin ? choice.type : 'app:' + choice.appId;
                                return (
                                    <div
                                        key={key}
                                        className={cn(
                                            'flex min-w-0 items-center rounded-lg border bg-card transition-colors hover:border-primary/40 hover:bg-muted/50',
                                            active && 'border-primary',
                                        )}
                                    >
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            aria-label={source ? label + ' · ' + source : label}
                                            aria-pressed={Boolean(active)}
                                            data-testid={'database-' + key}
                                            className="h-14 min-w-0 flex-1 justify-start gap-3 px-3 hover:bg-transparent"
                                            onClick={() => onPick(choice)}
                                        >
                                            <span className="grid size-6 shrink-0 place-items-center">
                                                <DatabaseTypeIcon type={builtin ? choice.type : label} icon={item?.installed?.icon} />
                                            </span>
                                            <span className="min-w-0 text-left">
                                                <span className="block truncate" title={label}>
                                                    {label}
                                                </span>
                                                {source && (
                                                    <span className="block truncate text-xs text-muted-foreground" title={source}>
                                                        {source}
                                                    </span>
                                                )}
                                            </span>
                                            {active && <Check className="ml-auto size-4 shrink-0" />}
                                        </Button>
                                        {item && (
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon-sm"
                                                className="mr-1 text-muted-foreground"
                                                data-testid={'app-details-' + item.id}
                                                aria-label={t('Driver Details', { name: item.installed?.manifest.name ?? label })}
                                                onClick={() => setDetail(item.id)}
                                            >
                                                <Info />
                                            </Button>
                                        )}
                                    </div>
                                );
                            })}
                        {showAvailable &&
                            formats.map(format => (
                                <Button
                                    key={format.id}
                                    type="button"
                                    variant="outline"
                                    aria-label={format.label}
                                    data-testid={'database-file-' + format.id}
                                    className="h-[58px] min-w-0 justify-start gap-3 rounded-lg bg-card px-3 shadow-none hover:border-primary/40 hover:bg-muted/50"
                                    onClick={() => onOpenFiles(format)}
                                >
                                    <FileTypeIcon sourceType={format.id} className="size-6 shrink-0 text-primary" />
                                    {format.label}
                                </Button>
                            ))}
                        {other.map(item => renderApp(item))}
                    </div>
                )}
                {enabled && failure && (
                    <div role="alert" className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 p-3 text-sm">
                        {errorLabel(failure)}
                        <Button type="button" size="sm" variant="outline" disabled={refreshing} onClick={retry}>
                            {appsT('retry')}
                        </Button>
                    </div>
                )}
                {enabled && refreshing && !showAvailable && !other.length && <DelayedLoader className="py-2" />}
                {!showAvailable && !other.length && !(enabled && (refreshing || failure)) && (
                    <p role="status" className="py-10 text-center text-sm text-muted-foreground">
                        {t('No Databases Found')}
                    </p>
                )}
            </div>
            {installing && (job || pending === 'install') && (
                <div className="mx-5 mt-auto mb-3 flex shrink-0 items-center gap-4 rounded-lg border bg-popover px-4 py-2 text-popover-foreground shadow-md">
                    <span className="max-w-1/3 shrink-0 truncate text-sm font-medium">{installing.label}</span>
                    <Installation
                        job={job ?? { appId: installing.item.id, action: 'install', phase: started ? 'finishing' : 'preparing', received: 0, total: 0 }}
                        cancel={canManage && pending !== 'cancel' ? () => cancelInstall(installing.item.id) : undefined}
                    />
                </div>
            )}
        </div>
    );
}
