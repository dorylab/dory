'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { createOrganization, slugifyOrganizationName } from '@/lib/organization/api';

export function CreateTeamForm({ onCancel, onCreated }: { onCancel?: () => void; onCreated?: (slug: string) => void }) {
    const router = useRouter();
    const t = useTranslations('TeamNavigation');
    const common = useTranslations('Common');
    const [name, setName] = useState('');
    const mutation = useMutation({
        mutationFn: (teamName: string) =>
            createOrganization({
                name: teamName,
                slug: `${slugifyOrganizationName(teamName) || 'team'}-${crypto.randomUUID().slice(0, 8)}`,
            }),
        onSuccess: team => {
            if (onCreated) onCreated(team.slug);
            else router.replace('/' + encodeURIComponent(team.slug));
        },
    });

    return (
        <form
            className="grid gap-4"
            onSubmit={event => {
                event.preventDefault();
                if (name.trim() && !mutation.isPending) mutation.mutate(name.trim());
            }}
        >
            <div className="grid gap-2">
                <Label htmlFor="team-name">{t('Name')}</Label>
                <Input id="team-name" value={name} onChange={event => setName(event.target.value)} required />
            </div>
            {mutation.isError && (
                <p role="alert" className="text-sm text-destructive">
                    {t('CreateFailed')}
                </p>
            )}
            <div className={onCancel ? 'flex justify-end gap-2' : 'grid'}>
                {onCancel && (
                    <Button type="button" variant="outline" onClick={onCancel} disabled={mutation.isPending}>
                        {common('cancel')}
                    </Button>
                )}
                <Button type="submit" disabled={!name.trim() || mutation.isPending}>
                    {mutation.isPending ? t('Creating') : t('Create')}
                </Button>
            </div>
        </form>
    );
}
