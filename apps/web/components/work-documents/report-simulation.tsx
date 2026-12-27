'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { SelectItem } from '@/registry/new-york-v4/ui/select';
import type { ReportSimulation, ScenarioInput, ScenarioOutput, WorkEvidence } from '@dory/shared/types/work-document';
import { Calculator, Plus, RotateCcw, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { numericColumns } from '@/lib/work-documents/report-explore';
import { marginPreset, reportSimulationSchema, runSimulation, validateSimulationColumns } from '@/lib/work-documents/report-simulation';
import { ReportSelect } from './report-select';

function Field({ label, value, onChange, type = 'text' }: { label: string; value: string | number; onChange: (next: string) => void; type?: 'number' | 'text' }) {
    return (
        <label className="grid min-w-0 gap-1 text-xs">
            {label}
            <Input type={type} value={Number.isNaN(value) ? '' : value} onChange={event => onChange(event.target.value)} />
        </label>
    );
}
export function SimulationEditor({ source, initial, onSave }: { source: WorkEvidence; initial?: ReportSimulation; onSave: (value?: ReportSimulation) => void }) {
    const t = useTranslations('ReportSimulation');
    const [open, setOpen] = useState(false);
    const columns = source.truncated ? source.columns : numericColumns(source);
    const preset = () => marginPreset(columns[0] ?? 'value', columns[1] ?? 'cost');
    const [draft, setDraft] = useState<ReportSimulation>(() => initial ?? preset());
    const [error, setError] = useState('');
    const patchInput = (index: number, change: Partial<ScenarioInput>) =>
        setDraft({ ...draft, inputs: draft.inputs.map((item, i) => (i === index ? { ...item, ...change } : item)) });
    const patchOutput = (index: number, change: Partial<ScenarioOutput>) =>
        setDraft({ ...draft, outputs: draft.outputs.map((item, i) => (i === index ? { ...item, ...change } : item)) });
    const save = () => {
        const parsed = reportSimulationSchema.safeParse(draft);
        if (!parsed.success) {
            setError(t('invalidFormula'));
            return;
        }
        try {
            validateSimulationColumns(parsed.data, source.columns);
        } catch {
            setError(t('missingColumn'));
            return;
        }
        onSave(parsed.data);
        setOpen(false);
    };
    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                if (next) {
                    setDraft(initial ?? preset());
                    setError('');
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="mt-2 h-7 gap-1 px-2 text-xs" data-testid="report-simulation-editor">
                    <Calculator className="size-3.5" />
                    {t('configure')}
                </Button>
            </DialogTrigger>
            <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{t('configure')}</DialogTitle>
                    <DialogDescription>{t('syntax')}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 space-y-3 overflow-auto px-1">
                    <p className="text-muted-foreground text-xs break-words">
                        {t('fields')} · {source.columns.join(', ')}
                    </p>
                    {draft.inputs.map((input, i) => (
                        <fieldset key={i} className="space-y-2 rounded-lg border p-3">
                            <legend className="px-1 text-xs font-medium">
                                {t('input')} {i + 1}
                            </legend>
                            <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-4">
                                <Field label={t('label')} value={input.label} onChange={label => patchInput(i, { label })} />
                                <Field label={t('id')} value={input.id} onChange={id => patchInput(i, { id })} />
                                <Field label={t('unit')} value={input.unit ?? ''} onChange={unit => patchInput(i, { unit })} />
                                <ReportSelect
                                    aria-label={t('input')}
                                    className="w-full"
                                    value={input.control}
                                    onValueChange={value => patchInput(i, { control: value as ScenarioInput['control'] })}
                                >
                                    {(['number', 'slider', 'select'] as const).map(type => (
                                        <SelectItem key={type} value={type}>
                                            {t(type)}
                                        </SelectItem>
                                    ))}
                                </ReportSelect>
                            </div>
                            <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-6">
                                {(['minimum', 'maximum', 'step', 'baseline', 'defaultValue'] as const).map(field => (
                                    <Field
                                        key={field}
                                        type="number"
                                        label={t(field)}
                                        value={input[field]}
                                        onChange={value => patchInput(i, { [field]: value === '' ? Number.NaN : Number(value) })}
                                    />
                                ))}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t('remove')}
                                    disabled={draft.inputs.length === 1}
                                    onClick={() => setDraft({ ...draft, inputs: draft.inputs.filter((_, index) => i !== index) })}
                                >
                                    <X />
                                </Button>
                            </div>
                            {input.control === 'select' && (
                                <label className="block text-xs">
                                    {t('options')}
                                    <Input
                                        defaultValue={input.options?.join(', ')}
                                        onChange={event => patchInput(i, { options: event.target.value.split(',').map(value => (value.trim() ? Number(value) : NaN)) })}
                                    />
                                </label>
                            )}
                        </fieldset>
                    ))}
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={draft.inputs.length >= 8}
                        onClick={() => setDraft({ ...draft, inputs: [...draft.inputs, { ...preset().inputs[0], id: 'input' + (draft.inputs.length + 1), label: t('input') }] })}
                    >
                        <Plus />
                        {t('input')}
                    </Button>
                    {draft.outputs.map((output, i) => (
                        <fieldset key={i} className="space-y-2 rounded-lg border p-3">
                            <legend className="px-1 text-xs font-medium">
                                {t('output')} {i + 1}
                            </legend>
                            <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-4">
                                <Field label={t('label')} value={output.label} onChange={label => patchOutput(i, { label })} />
                                <Field label={t('id')} value={output.id} onChange={id => patchOutput(i, { id })} />
                                <Field label={t('unit')} value={output.unit ?? ''} onChange={unit => patchOutput(i, { unit })} />
                                <ReportSelect
                                    aria-label={t('output')}
                                    className="w-full"
                                    value={output.display}
                                    onValueChange={value => patchOutput(i, { display: value as ScenarioOutput['display'] })}
                                >
                                    {(['number', 'percent', 'bar'] as const).map(type => (
                                        <SelectItem key={type} value={type}>
                                            {t(type)}
                                        </SelectItem>
                                    ))}
                                </ReportSelect>
                            </div>
                            <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                                <Field label={t('formula')} value={output.formula} onChange={formula => patchOutput(i, { formula })} />
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t('remove')}
                                    disabled={draft.outputs.length === 1}
                                    onClick={() => setDraft({ ...draft, outputs: draft.outputs.filter((_, index) => i !== index) })}
                                >
                                    <X />
                                </Button>
                            </div>
                        </fieldset>
                    ))}
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={draft.outputs.length >= 8}
                        onClick={() =>
                            setDraft({
                                ...draft,
                                outputs: [...draft.outputs, { id: 'output' + (draft.outputs.length + 1), label: t('output'), display: 'number', formula: 'count()' }],
                            })
                        }
                    >
                        <Plus />
                        {t('output')}
                    </Button>
                </div>
                {error && (
                    <p role="alert" className="text-destructive text-sm">
                        {error}
                    </p>
                )}
                <DialogFooter>
                    {initial && (
                        <Button
                            variant="ghost"
                            onClick={() => {
                                onSave(undefined);
                                setOpen(false);
                            }}
                        >
                            {t('remove')}
                        </Button>
                    )}
                    <Button variant="outline" onClick={() => setOpen(false)}>
                        {t('cancel')}
                    </Button>
                    <Button onClick={save} data-testid="report-simulation-apply">
                        {t('apply')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function SimulationPanel({ source, config }: { source: WorkEvidence; config: ReportSimulation }) {
    const t = useTranslations('ReportSimulation');
    const locale = useLocale();
    const [values, setValues] = useState(() => new Map(config.inputs.map(input => [input.id, input.defaultValue])));
    const result = useMemo(() => runSimulation(config, source, values), [source, config, values]);
    return (
        <section className="mt-4 space-y-3 border-t pt-3 text-xs tabular-nums" data-testid="report-simulation">
            <div className="flex items-center justify-between gap-2">
                <strong>{t('title')}</strong>
                <Button variant="ghost" size="sm" className="h-6 px-1 text-xs" onClick={() => setValues(new Map(config.inputs.map(input => [input.id, input.baseline])))}>
                    <RotateCcw />
                    {t('reset')}
                </Button>
            </div>
            <p className="text-muted-foreground">
                {t('local')} · {new Date(source.capturedAt).toLocaleDateString(locale)}
            </p>
            {config.inputs.map(input => {
                const update = (value: string) => setValues(previous => new Map(previous).set(input.id, value === '' ? NaN : Number(value)));
                const value = values.get(input.id) ?? input.defaultValue;
                return (
                    <label key={input.id} className="grid gap-1.5">
                        <span>
                            {input.label} · {input.minimum} – {input.maximum} {input.unit}
                        </span>
                        {input.control === 'select' ? (
                            <ReportSelect aria-label={input.label} value={String(value)} onValueChange={update}>
                                {input.options?.map(option => (
                                    <SelectItem key={option} value={String(option)}>
                                        {option} {input.unit}
                                    </SelectItem>
                                ))}
                            </ReportSelect>
                        ) : (
                            <div className="flex items-center gap-2">
                                <Input
                                    aria-label={input.label}
                                    type={input.control === 'slider' ? 'range' : 'number'}
                                    className={input.control === 'slider' ? 'h-5 min-w-0 flex-1 border-0 p-0 accent-primary shadow-none' : ''}
                                    min={input.minimum}
                                    max={input.maximum}
                                    step={input.step}
                                    value={Number.isFinite(value) ? value : ''}
                                    onChange={event => update(event.target.value)}
                                />
                                {input.control === 'slider' && (
                                    <span className="shrink-0 whitespace-nowrap">
                                        {value}
                                        {input.unit}
                                    </span>
                                )}
                            </div>
                        )}
                    </label>
                );
            })}
            {result.issue ? (
                <p role="alert" className="text-destructive">
                    {t(result.issue)}
                </p>
            ) : (
                <div aria-live="polite" className="space-y-3">
                    {result.outputs?.map(output => {
                        const formatter = new Intl.NumberFormat(locale, {
                            style: output.display === 'percent' ? 'percent' : 'decimal',
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                        });
                        const size = Math.max(1, Math.abs(output.actual), Math.abs(output.simulated));
                        return (
                            <div key={output.id}>
                                <p className="mb-1 break-words font-medium">{output.label}</p>
                                {(['actual', 'simulated'] as const).map(field => (
                                    <div key={field} className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
                                        <span className="text-muted-foreground">{t(field)}</span>
                                        <div>
                                            {output.display === 'bar' && (
                                                <div
                                                    style={{ width: (Math.abs(output[field]) / size) * 100 + '%' }}
                                                    className={field === 'actual' ? 'h-1.5 rounded bg-muted-foreground' : 'h-1.5 rounded bg-primary'}
                                                />
                                            )}
                                        </div>
                                        <strong>
                                            {formatter.format(output[field])}
                                            {output.unit}
                                        </strong>
                                    </div>
                                ))}
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
