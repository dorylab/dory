'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Layers, Plus, SlidersHorizontal, X } from 'lucide-react';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { RadioGroup, RadioGroupItem } from '@/registry/new-york-v4/ui/radio-group';
import { workRequest } from '@/lib/work-documents/client';
import { invalidateAiAvailability } from '@/lib/client/ai-availability';
import type { WorkProviderCatalog } from '@/lib/work-documents/model-selection';

const url = '/api/organization/ai-providers/work-models';

export function useWorkProviders(organization: string, enabled: boolean) {
    return useQuery({
        queryKey: ['organization-ai-providers', organization, 'work-models'],
        queryFn: () => workRequest<{ providers: WorkProviderCatalog[] }>(url),
        enabled,
    });
}

export function WorkModelSettings({ organization, provider }: { organization: string; provider: WorkProviderCatalog }) {
    const t = useTranslations('WorkModelSettings');
    const badges = useTranslations('OrganizationSettings.Ai.Badges');
    const [editing, setEditing] = useState(false);
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t bg-muted/25 px-4 py-2.5">
            <div className="flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-x-3 gap-y-2">
                <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <Layers className="size-3.5" />
                    {t('Title')}
                </span>
                <ul className="flex max-h-28 min-w-0 flex-1 basis-44 flex-wrap gap-1.5 overflow-y-auto">
                    {provider.models.map((model, index) => (
                        <li key={model.id} title={model.id} className="flex max-w-full items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs">
                            <span className="truncate">{model.label}</span>
                            {index === 0 && <span className="shrink-0 font-medium text-primary">{t('Default')}</span>}
                            {model.unavailable || model.supportsTools === false ? <Badge variant="outline">{badges('NotAvailable')}</Badge> : null}
                        </li>
                    ))}
                </ul>
            </div>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" aria-label={t('Manage') + ' · ' + provider.label} onClick={() => setEditing(true)}>
                <SlidersHorizontal className="size-3.5" />
                {t('Manage')}
            </Button>
            {editing && <WorkModelEditor provider={provider} organization={organization} close={() => setEditing(false)} />}
        </div>
    );
}

function WorkModelEditor({ provider, organization, close }: { provider: WorkProviderCatalog; organization: string; close: () => void }) {
    const t = useTranslations('WorkModelSettings');
    const client = useQueryClient();
    const [automatic, setAutomatic] = useState(provider.catalogMode === 'automatic');
    const [rows, setRows] = useState(() =>
        (provider.catalogMode === 'automatic' ? provider.models.slice(0, 1) : provider.models).map(model => ({ ...model, key: crypto.randomUUID() })),
    );
    const [defaultKey, setDefaultKey] = useState(rows[0].key);
    const valid = rows.every(row => row.id.trim() && row.label.trim()) && new Set(rows.map(row => row.id.trim())).size === rows.length;
    const save = useMutation({
        mutationFn: () =>
            workRequest(url, {
                configId: provider.configId,
                provider: provider.provider,
                models: automatic
                    ? null
                    : [rows.find(row => row.key === defaultKey)!, ...rows.filter(row => row.key !== defaultKey)].map(({ id, label }) => ({ id: id.trim(), label: label.trim() })),
            }),
        onSuccess: async () => {
            await Promise.all([client.invalidateQueries({ queryKey: ['organization-ai-providers', organization] }), invalidateAiAvailability(client, organization)]);
            close();
        },
    });
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && !save.isPending) close();
            }}
        >
            <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle className="pr-6 [overflow-wrap:anywhere]">{t('Edit', { provider: provider.label })}</DialogTitle>
                </DialogHeader>
                <fieldset disabled={save.isPending} className="-mx-1 min-h-0 min-w-0 space-y-3 overflow-y-auto p-1">
                    {provider.catalogMode && (
                        <label className="flex items-center justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
                            {t('Automatic')}
                            <Switch checked={automatic} onCheckedChange={setAutomatic} />
                        </label>
                    )}
                    {!automatic && (
                        <>
                            <RadioGroup className="gap-0 divide-y overflow-hidden rounded-lg border" value={defaultKey} onValueChange={setDefaultKey} aria-label={t('Default')}>
                                <div aria-hidden className="hidden grid-cols-[6rem_1fr_1.5fr_2rem] gap-3 bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground sm:grid">
                                    <span className="text-center">{t('Default')}</span>
                                    <span>{t('Name')}</span>
                                    <span>{t('ModelId')}</span>
                                </div>
                                {rows.map((row, index) => (
                                    <div key={row.key} className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-3 p-3 sm:grid-cols-[6rem_1fr_1.5fr_2rem]">
                                        <label className="flex cursor-pointer items-center gap-2 text-xs sm:justify-center">
                                            <RadioGroupItem value={row.key} aria-label={t('Default') + ' ' + (row.label || index + 1)} />
                                            <span className="sm:sr-only">{t('Default')}</span>
                                        </label>
                                        {(['label', 'id'] as const).map(field => (
                                            <label key={field} className="col-span-2 min-w-0 space-y-1 text-xs sm:col-span-1 sm:space-y-0">
                                                <span className="sm:sr-only">{t(field === 'id' ? 'ModelId' : 'Name')}</span>
                                                <Input
                                                    value={row[field]}
                                                    maxLength={field === 'id' ? 200 : 120}
                                                    onChange={event => setRows(rows.map(item => (item.key === row.key ? { ...item, [field]: event.target.value } : item)))}
                                                />
                                            </label>
                                        ))}
                                        <Button
                                            size="icon-sm"
                                            className="col-start-2 row-start-1 text-muted-foreground hover:text-destructive sm:col-auto sm:row-auto"
                                            variant="ghost"
                                            disabled={rows.length === 1}
                                            aria-label={t('Remove') + ' ' + row.label}
                                            onClick={() => {
                                                const next = rows.filter(item => item.key !== row.key);
                                                setRows(next);
                                                if (row.key === defaultKey) setDefaultKey(next[0].key);
                                            }}
                                        >
                                            <X className="size-4" />
                                        </Button>
                                    </div>
                                ))}
                            </RadioGroup>
                            <Button variant="outline" size="sm" disabled={rows.length >= 100} onClick={() => setRows([...rows, { key: crypto.randomUUID(), id: '', label: '' }])}>
                                <Plus />
                                {t('Add')}
                            </Button>
                        </>
                    )}
                    {save.error && (
                        <p role="alert" className="text-sm text-destructive">
                            {save.error.message}
                        </p>
                    )}
                </fieldset>
                <DialogFooter>
                    <Button variant="outline" disabled={save.isPending} onClick={close}>
                        {t('Cancel')}
                    </Button>
                    <Button disabled={(!automatic && !valid) || save.isPending} onClick={() => save.mutate()}>
                        {t('Save')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
