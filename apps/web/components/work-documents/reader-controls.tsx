'use client';

import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useTranslations } from 'next-intl';

import type { ReaderControls, ReaderSelection } from '@/lib/work-documents/report-publication';

export function ReaderControlFields({ controls, apply, pending }: { controls: ReaderControls; apply: (selection: ReaderSelection) => void; pending?: boolean }) {
    const t = useTranslations('ReportGrant');
    const [narrow, setNarrow] = useState(controls.narrow);
    const [values, setValues] = useState(() => controls.inputs.map(input => String(input.value)));
    const change = (index: number, value: string) => setValues(previous => previous.map((current, i) => (i === index ? value : current)));
    const invalid = values.some((value, i) => {
        const input = controls.inputs[i];
        const n = Number(value);
        return (
            !value.trim() ||
            !Number.isFinite(n) ||
            n < input.minimum ||
            n > input.maximum ||
            (input.control !== 'select' && Math.abs((n - input.minimum) / input.step - Math.round((n - input.minimum) / input.step)) > 1e-7)
        );
    });
    if (!controls.choices.length && !controls.inputs.length) return null;
    return (
        <section className="grid gap-2 rounded-md border p-3 text-sm" data-testid="reader-controls">
            <div className="flex flex-wrap items-end gap-2">
                {controls.choices.length > 0 && (
                    <label className="grid gap-1">
                        {t('filter')}
                        <Select value={String(controls.choices.findIndex(v => v === narrow))} onValueChange={index => index !== null && setNarrow(controls.choices[Number(index)])}>
                            <SelectTrigger aria-label={t('filter')}>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="-1">{t('all')}</SelectItem>
                                {controls.choices.map((choice, index) => (
                                    <SelectItem value={String(index)} key={choice}>
                                        {choice}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </label>
                )}
                {controls.inputs.map((input, index) => (
                    <label className="grid gap-1" key={index}>
                        {input.label} {input.unit}
                        {input.control === 'select' ? (
                            <Select value={values[index]} onValueChange={v => v !== null && change(index, v)}>
                                <SelectTrigger aria-label={input.label}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {input.options?.map(v => (
                                        <SelectItem value={String(v)} key={v}>
                                            {v}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        ) : (
                            <Input
                                type="number"
                                className="w-32"
                                aria-label={input.label}
                                value={values[index]}
                                min={input.minimum}
                                max={input.maximum}
                                step={input.step}
                                onChange={e => change(index, e.target.value)}
                            />
                        )}
                    </label>
                ))}
                <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    disabled={pending || invalid}
                    onClick={() => apply({ narrow, values: values.length ? values.map(Number) : undefined })}
                >
                    {t('calculate')}
                </Button>
                <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => {
                        setNarrow(undefined);
                        setValues(controls.inputs.map(input => String(input.value)));
                        apply({});
                    }}
                >
                    {t('reset')}
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('baselineHint')}</p>
        </section>
    );
}
