'use client';

import { useState } from 'react';
import { useParams, usePathname } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { SettingsRow } from './SettingsRow';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Skeleton } from '@/registry/new-york-v4/ui/skeleton';
import { getFullOrganization, getOrganizationAccess, isValidOrganizationSlug, updateOrganization } from '@/lib/organization/api';

function replaceOrganizationInPath(pathname: string, currentSlug: string, nextSlug: string) {
    const segments = pathname.split('/').filter(Boolean);
    if (!segments.length) {
        return `/${nextSlug}`;
    }

    if (segments[0] === currentSlug) {
        segments[0] = nextSlug;
        return `/${segments.join('/')}`;
    }

    return `/${nextSlug}`;
}

export function DesktopWorkspacePanel() {
    const t = useTranslations();
    const { data } = useCurrentOrganizationAccess();
    if (!data) return null;

    return (
        <div className="divide-y">
            <SettingsRow label={t('OrganizationSettings.Organization.Fields.Name')}>
                <span className="text-sm">{data.organization?.name || t('Auth.LocalWorkspace.Name')}</span>
            </SettingsRow>
            <SettingsRow label={t('DoryUI.Settings.WorkspaceId')}>
                <span className="select-all break-all text-sm text-muted-foreground">{data.organizationId}</span>
            </SettingsRow>
        </div>
    );
}

export function OrganizationPanel() {
    const params = useParams<{ organization: string }>();
    const pathname = usePathname();
    const organizationSlug = params.organization;
    const t = useTranslations('OrganizationSettings.Organization');
    const queryClient = useQueryClient();
    const [nameOverride, setNameOverride] = useState<string | null>(null);
    const [slugOverride, setSlugOverride] = useState<string | null>(null);

    const organizationQuery = useQuery({
        queryKey: ['organization-full', organizationSlug],
        queryFn: () => getFullOrganization({ organizationSlug }),
    });
    const accessQuery = useQuery({
        queryKey: ['organization-access', organizationSlug],
        queryFn: () => getOrganizationAccess(),
    });

    const updateMutation = useMutation({
        mutationFn: () => {
            const name = nameOverride ?? organizationQuery.data?.name ?? '';
            const slug = slugOverride ?? organizationQuery.data?.slug ?? '';
            if (!slug.trim()) {
                throw new Error(t('Errors.SlugRequired'));
            }

            if (!isValidOrganizationSlug(slug)) {
                throw new Error(t('Errors.SlugInvalid'));
            }

            return updateOrganization({
                organizationId: organizationQuery.data!.id,
                name: name.trim(),
                slug: slug.trim(),
            });
        },
        onSuccess: async updated => {
            toast.success(t('Toasts.Updated'));
            setNameOverride(null);
            setSlugOverride(null);
            await queryClient.invalidateQueries({ queryKey: ['organization-full'] });
            await queryClient.invalidateQueries({ queryKey: ['organization-list'] });
            if (updated?.slug && updated.slug !== organizationSlug) {
                window.location.assign(replaceOrganizationInPath(pathname, organizationSlug, updated.slug));
            }
        },
        onError: error => {
            toast.error(error instanceof Error ? error.message : t('Toasts.UpdateFailed'));
        },
    });

    const organization = organizationQuery.data;
    const access = accessQuery.data;
    const canUpdate = Boolean(access?.permissions?.organization?.update);
    const isInitialLoading = organizationQuery.isLoading && !organization;
    const name = nameOverride ?? organization?.name ?? '';
    const slug = slugOverride ?? organization?.slug ?? '';

    if (isInitialLoading) {
        return (
            <div className="flex w-full flex-col gap-6">
                <div className="grid gap-2">
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-9 w-full" />
                </div>
                <div className="grid gap-2">
                    <Skeleton className="h-4 w-12" />
                    <Skeleton className="h-9 w-full" />
                </div>
                <div className="flex justify-end">
                    <Skeleton className="h-9 w-28" />
                </div>
            </div>
        );
    }

    return (
        <div className="flex w-full flex-col gap-6">
            <div className="grid gap-2">
                <Label htmlFor="organization-name">{t('Fields.Name')}</Label>
                <Input
                    id="organization-name"
                    value={name}
                    onChange={event => setNameOverride(event.target.value)}
                    disabled={!organization || !canUpdate || updateMutation.isPending}
                />
            </div>
            <div className="grid gap-2">
                <Label htmlFor="organization-slug">{t('Fields.Slug')}</Label>
                <Input
                    id="organization-slug"
                    value={slug}
                    onChange={event => setSlugOverride(event.target.value)}
                    disabled={!organization || !canUpdate || updateMutation.isPending}
                />
            </div>
            <div className="flex items-center justify-end">
                <Button onClick={() => updateMutation.mutate()} disabled={!organization || !canUpdate || !name.trim() || !slug.trim() || updateMutation.isPending}>
                    {updateMutation.isPending ? t('Saving') : t('SaveChanges')}
                </Button>
            </div>
        </div>
    );
}
