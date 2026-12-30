'use client';
import { useId } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RemoteField, RemoteValues } from '@getdory/app-protocol';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { Select, SelectContent, SelectItem, SelectValue, SelectTrigger } from '@/registry/new-york-v4/ui/select';

export function RemoteFields({ fields, values, change, disabled }: { fields: RemoteField[]; values: RemoteValues; change: (v: RemoteValues) => void; disabled: boolean }) {
    const base = useId();
    const locale = useLocale().split('-')[0];
    const t = useTranslations('AppCenter');
    return (
        <>
            <p className="text-sm text-muted-foreground">{t('remoteWarning')}</p>
            {fields.map(f => {
                if (f.when && values[f.when.key] !== f.when.value) return null;
                const id = base + f.key,
                    value = values[f.key] ?? '';
                const set = (next: string) => change({ ...values, [f.key]: next });
                const label = (locale === 'zh' || locale === 'ja' || locale === 'es' ? f.labelI18n?.[locale] : undefined) ?? f.label;
                return (
                    <div key={f.key} className="space-y-2">
                        <Label htmlFor={id}>
                            {label}
                            {f.required ? ' *' : ''}
                        </Label>
                        {f.kind === 'select' ? (
                            <Select value={value} disabled={disabled} onValueChange={value => value !== null && set(value)}>
                                <SelectTrigger className="w-full" id={id}>
                                    <SelectValue placeholder={label} />
                                </SelectTrigger>
                                <SelectContent>
                                    {f.options?.map(o => (
                                        <SelectItem key={o} value={o}>
                                            {o}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        ) : f.kind === 'boolean' ? (
                            <Switch id={id} disabled={disabled} checked={value === 'true'} onCheckedChange={v => set(String(v))} />
                        ) : f.kind === 'textarea' ? (
                            <Textarea id={id} disabled={disabled} value={value} onChange={e => set(e.target.value)} />
                        ) : (
                            <Input
                                id={id}
                                type={f.kind === 'password' ? 'password' : f.kind === 'number' ? 'number' : 'text'}
                                autoComplete={f.kind === 'password' ? 'new-password' : 'off'}
                                disabled={disabled}
                                value={value}
                                onChange={e => set(e.target.value)}
                            />
                        )}
                    </div>
                );
            })}
        </>
    );
}
