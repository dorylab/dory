'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

export function AuthorizeShareService({ id, session, organizations, initial }: { id: string; session: string; organizations: { id: string; label: string }[]; initial: string }) {
    const t = useTranslations('ShareConnection');
    const [organizationId, setOrganization] = useState(initial);
    const [code, setCode] = useState('');
    const decision = useMutation({
        mutationFn: async (approved: boolean) => {
            const response = await fetch('/api/report-sharing/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'decide', id, session, organizationId, approved, code }),
            });
            if (!response.ok) throw new Error((await response.json()).error);
            return approved;
        },
    });
    if (decision.isSuccess)
        return (
            <p role="status" className="text-sm">
                {decision.data ? t('Accepted') : t('DENIED')}
            </p>
        );
    return (
        <form
            className="space-y-4"
            onSubmit={event => {
                event.preventDefault();
                decision.mutate(true);
            }}
        >
            <p className="text-sm text-muted-foreground">{t('Scope')}</p>
            <Select disabled={decision.isPending} value={organizationId} onValueChange={value => value !== null && setOrganization(value)}>
                <SelectTrigger aria-label={t('Workspace')} className="w-full">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    {organizations.map(org => (
                        <SelectItem key={org.id} value={org.id}>
                            {org.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <label className="block space-y-2 text-sm">
                <span>{t('Verify')}</span>
                <Input
                    value={code}
                    required
                    maxLength={8}
                    autoComplete="off"
                    autoCapitalize="characters"
                    disabled={decision.isPending}
                    className="font-mono uppercase tracking-widest"
                    onChange={event => setCode(event.target.value.trim())}
                />
            </label>
            {decision.isError && (
                <p role="alert" className="text-sm text-destructive">
                    {t(decision.error.message === 'INVALID_CODE' ? 'InvalidCode' : 'EXPIRED')}
                </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" disabled={decision.isPending} onClick={() => decision.mutate(false)}>
                    {t('Cancel')}
                </Button>
                <Button type="submit" disabled={decision.isPending || !/^[a-f\d]{8}$/i.test(code)}>
                    {t('Allow')}
                </Button>
            </div>
        </form>
    );
}
