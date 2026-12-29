'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { type FieldValues, type UseFormReturn } from 'react-hook-form';
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/registry/new-york-v4/ui/form';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';

export type CertificateFieldProps = {
    form: UseFormReturn<FieldValues>;
    label: string;
    sourceName: string;
    pathName: string;
    contentName: string;
    hasContentName: string;
    placeholder: string;
    browse?: boolean;
};

function hasText(value: unknown) {
    return typeof value === 'string' && value.trim() !== '';
}

export function CertificateField({ form, label, sourceName, pathName, contentName, hasContentName, placeholder, browse }: CertificateFieldProps) {
    const input = useRef<HTMLInputElement>(null);
    const t = useTranslations('Connections.ConnectionContent');
    const source = form.watch(sourceName);
    const pathValue = form.watch(pathName);
    const hasContent = Boolean(form.watch(hasContentName));
    const contentValue = form.watch(contentName);

    useEffect(() => {
        if (source === 'content' || hasText(pathValue)) return;
        form.setValue(sourceName, 'content', { shouldDirty: false, shouldValidate: false });
    }, [form, pathValue, source, sourceName]);

    return (
        <FormField
            control={form.control}
            name={contentName}
            render={({ field }) => (
                <FormItem className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                        <FormLabel className="text-sm font-medium">{label}</FormLabel>
                        {browse && (
                            <>
                                <input
                                    ref={input}
                                    type="file"
                                    accept=".pem,.crt,.cer,.key"
                                    hidden
                                    aria-label={t('Choose') + ' ' + label}
                                    onChange={async event => {
                                        const file = event.target.files?.[0];
                                        event.target.value = '';
                                        if (!file) return;
                                        const content = await file.text();
                                        form.setValue(sourceName, 'content', { shouldDirty: true });
                                        field.onChange(content);
                                    }}
                                />
                                <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => input.current?.click()}>
                                    {t('Choose')}
                                </Button>
                            </>
                        )}
                    </div>
                    {hasContent && !contentValue ? <span className="text-xs text-muted-foreground">Saved content will be reused.</span> : null}
                    <FormControl
                        render={
                            <Textarea
                                rows={4}
                                placeholder={placeholder}
                                {...field}
                                value={field.value ?? ''}
                                onChange={event => {
                                    form.setValue(sourceName, 'content', { shouldDirty: true, shouldValidate: false });
                                    field.onChange(event);
                                }}
                            />
                        }
                    />
                    <FormMessage />
                </FormItem>
            )}
        />
    );
}
