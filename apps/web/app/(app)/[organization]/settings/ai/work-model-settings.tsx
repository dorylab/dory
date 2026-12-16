'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { RadioGroup, RadioGroupItem } from '@/registry/new-york-v4/ui/radio-group';
import { workRequest } from '@/lib/work-documents/client';
import { invalidateAiAvailability } from '@/lib/client/ai-availability';
import { GUEST_WORK_CONFIG_ID, type WorkProviderCatalog } from '@/lib/work-documents/model-selection';

const url = '/api/organization/ai-providers/work-models';

export function WorkModelSettings({ organization }: { organization: string }) {
    const t = useTranslations('WorkModelSettings');
    const [editing, setEditing] = useState<WorkProviderCatalog | null>(null);
    const query = useQuery({
        queryKey: ['organization-ai-providers', organization, 'work-models'],
        queryFn: () => workRequest<{ providers: WorkProviderCatalog[] }>(url),
    });
    return (
        <section className="space-y-3">
            <h3 className="font-semibold">{t('Title')}</h3>
            {query.error && (
                <p role="alert" className="text-sm text-destructive">
                    {query.error.message}
                </p>
            )}
            {query.data?.providers.length === 0 && <p className="text-sm text-muted-foreground">{t('Empty')}</p>}
            {query.data?.providers.map(provider => (
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3" key={provider.configId}>
                    <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{provider.label}</div>
                        <div className="truncate text-xs text-muted-foreground">{t('Summary', { count: provider.models.length, model: provider.models[0].label })}</div>
                    </div>
                    {provider.configId !== GUEST_WORK_CONFIG_ID && (
                        <Button variant="outline" size="sm" onClick={() => setEditing(provider)}>
                            {t('Manage')}
                        </Button>
                    )}
                </div>
            ))}
            {editing && <WorkModelEditor provider={editing} organization={organization} close={() => setEditing(null)} />}
        </section>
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
            <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle>{t('Edit', { provider: provider.label })}</DialogTitle>
                </DialogHeader>
                <fieldset disabled={save.isPending} className="min-w-0 space-y-3">
                    {provider.catalogMode && (
                        <label className="flex items-center justify-between gap-3 text-sm">
                            {t('Automatic')}
                            <Switch checked={automatic} onCheckedChange={setAutomatic} />
                        </label>
                    )}
                    {!automatic && (
                        <>
                            <RadioGroup value={defaultKey} onValueChange={setDefaultKey} aria-label={t('Default')}>
                                {rows.map((row, index) => (
                                    <div key={row.key} className="grid grid-cols-[auto_1fr_auto] items-end gap-2 rounded-md border p-2 sm:grid-cols-[auto_1fr_1.5fr_auto]">
                                        <label className="flex items-center gap-1 self-center text-xs">
                                            <RadioGroupItem value={row.key} aria-label={t('Default') + ' ' + (row.label || index + 1)} />
                                            {t('Default')}
                                        </label>
                                        {(['label', 'id'] as const).map(field => (
                                            <label key={field} className="col-start-2 min-w-0 space-y-1 text-xs sm:col-start-auto">
                                                {t(field === 'id' ? 'ModelId' : 'Name')}
                                                <Input
                                                    value={row[field]}
                                                    maxLength={field === 'id' ? 200 : 120}
                                                    onChange={event => setRows(rows.map(item => (item.key === row.key ? { ...item, [field]: event.target.value } : item)))}
                                                />
                                            </label>
                                        ))}
                                        <Button
                                            size="icon"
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
                </fieldset>
                {save.error && (
                    <p role="alert" className="text-sm text-destructive">
                        {save.error.message}
                    </p>
                )}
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
