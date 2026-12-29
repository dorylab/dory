'use client';

import { useTranslations } from 'next-intl';
import { useMutation } from '@tanstack/react-query';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import type { RetrievalProviderModel } from '@dory/database/postgres/schemas/organization-ai-providers';
import { retrievalProtocols } from '@dory/ee/ai/provider-options';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { DelayedLoader } from '@/components/ui/delayed-loader';

type Protocol = RetrievalProviderModel['protocol'];
const example = { openai: 'text-embedding-3-small', cohere: 'rerank-v3.5', jina: 'jina-reranker-v2-base-multilingual' };

export function newRetrievalModel(protocol: Protocol): RetrievalProviderModel {
    return {
        purpose: protocol === 'openai' ? 'embedding' : 'rerank',
        protocol,
        dimensions: null,
        model: example[protocol],
        enabled: true,
        isDefault: false,
    };
}

export type RetrievalTestResult = { elapsedMs?: number; dimensions?: number; ranking?: { document: string; score: number }[] };

type SettingsProps = {
    provider: string;
    disabled: boolean;
    models: RetrievalProviderModel[];
    onChange: (models: RetrievalProviderModel[]) => void;
    onTest: (model: RetrievalProviderModel) => Promise<RetrievalTestResult>;
};

export function RetrievalModelSettings({ provider, disabled, models, onChange, onTest }: SettingsProps) {
    const t = useTranslations('OrganizationSettings.Ai');
    const protocols = retrievalProtocols(provider);
    const test = useMutation({
        mutationFn: onTest,
        retry: false,
        gcTime: 0,
    });
    if (!protocols.length) return null;
    const busy = disabled || test.isPending;
    const update = (index: number, patch: Partial<RetrievalProviderModel>) => {
        const next = { ...models[index], ...patch };
        if (!next.enabled) next.isDefault = false;
        onChange(
            models.map((model, i) => {
                if (i === index) return next;
                return next.isDefault && model.purpose === next.purpose && model.isDefault ? { ...model, isDefault: false } : model;
            }),
        );
    };
    return (
        <section className="space-y-2 border-t pt-3">
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">{t('Retrieval.Title')}</h3>
                <Button size="sm" variant="outline" disabled={busy || models.length >= 24} onClick={() => onChange([...models, { ...newRetrievalModel(protocols[0]), model: '' }])}>
                    <Plus className="size-4" />
                    {t('Retrieval.Add')}
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('Retrieval.Hint')}</p>
            {models.map((model, i) => {
                const current = test.variables === model;
                const result = current ? test.data : undefined;
                const conflict = models.some((other, j) => i !== j && other.purpose === model.purpose && other.model.trim() === model.model.trim());
                return (
                    <div key={i} className="space-y-2 rounded-lg border bg-muted/10 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <Select
                                value={model.protocol}
                                onValueChange={protocol => protocol !== null && update(i, { ...newRetrievalModel(protocol as Protocol), model: '' })}
                                disabled={busy || protocols.length === 1}
                            >
                                <SelectTrigger aria-label={t('Retrieval.Protocol')}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent positionerClassName="z-[70]">
                                    {protocols.map(protocol => (
                                        <SelectItem key={protocol} value={protocol}>
                                            {protocol === 'openai'
                                                ? 'OpenAI · ' + t('Retrieval.Embedding')
                                                : (protocol === 'cohere' ? 'Cohere' : 'Jina') + ' · ' + t('Retrieval.Rerank')}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <Input
                                className="min-w-40 flex-1"
                                value={model.model}
                                maxLength={160}
                                aria-label={t('Fields.ModelIdPlaceholder')}
                                aria-invalid={conflict}
                                placeholder={example[model.protocol]}
                                disabled={busy}
                                onChange={event => update(i, { model: event.target.value })}
                            />
                            {model.purpose === 'embedding' ? (
                                <Input
                                    className="w-28"
                                    type="number"
                                    min={1}
                                    max={65536}
                                    step={1}
                                    value={model.dimensions ?? ''}
                                    aria-label={t('Retrieval.Dimensions')}
                                    placeholder={t('Retrieval.Dimensions')}
                                    disabled={busy}
                                    onChange={event => update(i, { dimensions: event.target.value ? Number(event.target.value) : null })}
                                />
                            ) : null}
                        </div>
                        {conflict ? <p className="text-xs text-destructive">{t('Retrieval.Duplicate')}</p> : null}
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                            <Label className="inline-flex cursor-pointer items-center gap-2 has-disabled:cursor-not-allowed has-disabled:text-muted-foreground">
                                <Switch checked={model.enabled} disabled={busy} onCheckedChange={enabled => update(i, { enabled })} />
                                {t('Retrieval.Enabled')}
                            </Label>
                            <Label className="inline-flex cursor-pointer items-center gap-2 has-disabled:cursor-not-allowed has-disabled:text-muted-foreground">
                                <Checkbox checked={model.isDefault} disabled={busy || !model.enabled} onCheckedChange={value => update(i, { isDefault: value === true })} />
                                {t('Retrieval.Default')}
                            </Label>
                            <div className="ml-auto flex shrink-0 items-center gap-1">
                                <Button size="sm" variant="ghost" onClick={() => test.mutate(model)} disabled={busy || !model.model.trim()}>
                                    {current && test.isPending ? <DelayedLoader variant="inline" /> : <FlaskConical className="size-4" />}
                                    {t('Actions.TestProvider')}
                                </Button>
                                <Button aria-label={t('Actions.Delete')} size="icon-sm" variant="ghost" disabled={busy} onClick={() => onChange(models.filter((_, j) => i !== j))}>
                                    <Trash2 className="size-4" />
                                </Button>
                            </div>
                        </div>
                        {current && test.error ? (
                            <p role="alert" className="text-xs text-destructive">
                                {test.error.message}
                            </p>
                        ) : null}
                        {result ? (
                            <div role="status" className="space-y-1 border-t pt-2 text-xs tabular-nums">
                                <div>
                                    {t('Toasts.TestSucceeded')} · {result.elapsedMs} ms {result.dimensions ? '· ' + t('Retrieval.Dimensions') + ' ' + result.dimensions : null}
                                </div>
                                {result.ranking?.map(({ document, score }, rank) => (
                                    <div key={document} className="flex justify-between gap-2">
                                        <span>
                                            {rank + 1}. {document}
                                        </span>
                                        <span>{score.toFixed(4)}</span>
                                    </div>
                                ))}
                            </div>
                        ) : null}
                    </div>
                );
            })}
        </section>
    );
}
