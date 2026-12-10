'use client';

import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { setActiveOrganization } from '@/lib/organization/api';
import { Button } from '@/registry/new-york-v4/ui/button';

export function useActivateWorkspace() {
    return useMutation({
        mutationFn: (target: { id: string; slug?: string }) => setActiveOrganization({ organizationId: target.id }),
        onSuccess: (_, target) => {
            if (target.slug) window.location.assign(`/${encodeURIComponent(target.slug)}`);
            else window.location.reload();
        },
    });
}

export function WorkspaceActivation({ id, name }: { id: string; name: string }) {
    const activate = useActivateWorkspace();
    const t = useTranslations('AppSidebar');
    return (
        <main className="flex min-h-screen flex-col items-center justify-center gap-4">
            <h1 className="text-lg font-semibold">{name}</h1>
            <Button disabled={activate.isPending} onClick={() => activate.mutate({ id })}>
                {t('SwitchWorkspace')}
            </Button>
            {activate.isError && <p role="alert">{activate.error.message}</p>}
        </main>
    );
}
