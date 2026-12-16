'use client';

import { createElement, useCallback, useState } from 'react';
import Link from 'next/link';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useAiSettings } from '@/lib/client/ai-settings';
import { useGuestAi } from '@/components/guest-ai';
import type { AiAvailability, AiPurpose } from '@/lib/ai/availability';
import { isAiConsentError, isAiSetupError } from '@/lib/ai/errors';
import { authFetch } from './auth-fetch';

type Feedback = { toast?: boolean };
type CheckOptions = Feedback & { source?: 'local' | 'hosted' | 'guest' };

function availabilityQuery(organization: string, organizationId: string | undefined, userId: string | undefined, purpose: AiPurpose) {
    return queryOptions({
        queryKey: ['ai-availability', organization, organizationId, userId, purpose] as const,
        staleTime: 30_000,
        retry: false,
        meta: { silentError: true },
        networkMode: 'always',
        queryFn: async ({ signal }): Promise<AiAvailability> => {
            const response = await authFetch(`/api/ai/availability?purpose=${purpose}`, {
                signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
                cache: 'no-store',
            });
            if (!response.ok) throw new Error('AI availability check failed');
            return response.json();
        },
    });
}

export async function invalidateAiAvailability(client: QueryClient, organization: string) {
    await Promise.all([client.invalidateQueries({ queryKey: ['ai-availability', organization] }), client.invalidateQueries({ queryKey: ['work-models', organization] })]);
}

// Background features never open a dialog. A device with Dory AI turned off
// can still run automatic analysis on its own provider.
export function useAutomaticAi(purpose: AiPurpose = 'default', source?: CheckOptions['source']) {
    const desktop = isDesktopRuntime();
    const { organization, organizationId, userId } = useAiSettings();
    const { enabled } = useGuestAi();
    const query = useQuery({
        ...availabilityQuery(organization, organizationId, userId, purpose),
        enabled: desktop && !source && !enabled && Boolean(organizationId && userId),
    });
    if (!desktop || enabled) return true;
    if (source) return source === 'local';
    return query.isSuccess && query.data.status === 'ready';
}

type Notice = 'missing' | 'consent' | 'selected-hosted';

export function useAiAvailability(purpose: AiPurpose = 'default') {
    const client = useQueryClient();
    const router = useRouter();
    const t = useTranslations('AiSetup');
    const cloud = useTranslations('GuestAi');
    const { organization, organizationId, userId, href, canManage } = useAiSettings();
    const { confirm: consent, enabled, enable } = useGuestAi();
    const [notice, setNotice] = useState<Notice | null>(null);
    const query = useQuery({ ...availabilityQuery(organization, organizationId, userId, purpose), enabled: notice === 'missing' || notice === 'consent' });
    const clearSetup = useCallback(() => setNotice(null), []);
    const prompt = useCallback(
        (reason: Notice, feedback: Feedback, editable: boolean) => {
            if (!feedback.toast) {
                setNotice(reason);
                return;
            }
            const id = 'ai-setup-' + organization;
            if (reason !== 'missing') {
                toast(cloud('off'), {
                    id,
                    description: editable
                        ? createElement(Link, { href, className: 'underline underline-offset-2', onClick: () => toast.dismiss(id) }, t('OwnModel'))
                        : t('ContactAdmin'),
                    action: { label: cloud('enable'), onClick: enable },
                });
                return;
            }
            toast(t('Title'), {
                id,
                description: editable ? t('Description') : t('ContactAdmin'),
                action: editable ? { label: t('Action'), onClick: () => router.push(href) } : undefined,
            });
        },
        [cloud, enable, href, organization, router, t],
    );
    const confirm = useCallback(
        async (options: CheckOptions = {}) => {
            const availability = options.source
                ? { status: options.source === 'local' ? 'ready' : options.source, canManage }
                : await client.fetchQuery(availabilityQuery(organization, organizationId, userId, purpose)).catch(() => null);
            if (availability?.status === 'missing') {
                prompt('missing', options, availability.canManage);
                return false;
            }
            clearSetup();
            if (!isDesktopRuntime() || availability?.status === 'ready') return true;
            if (availability?.status !== 'hosted' && availability?.status !== 'guest') {
                toast.error(cloud('checkFailed'));
                return false;
            }
            const decision = await consent();
            if (decision === 'declined') prompt(options.source ? 'selected-hosted' : 'consent', options, availability.canManage);
            return decision === 'allowed';
        },
        [client, organization, organizationId, userId, purpose, canManage, clearSetup, consent, prompt, cloud],
    );
    const handleError = useCallback(
        (error: unknown, feedback: Feedback = {}) => {
            const { queryKey } = availabilityQuery(organization, organizationId, userId, purpose);
            const editable = client.getQueryData(queryKey)?.canManage ?? canManage;
            if (isDesktopRuntime() && isAiConsentError(error)) {
                void client.invalidateQueries({ queryKey: ['desktop-guest-ai'] });
                void client.invalidateQueries({ queryKey });
                prompt('selected-hosted', feedback, editable);
                return true;
            }
            if (!isAiSetupError(error)) return false;
            client.setQueryData(queryKey, { status: 'missing', canManage: editable });
            prompt('missing', feedback, editable);
            return true;
        },
        [client, organization, organizationId, userId, purpose, canManage, prompt],
    );
    const consentRequired = !enabled && (notice === 'selected-hosted' || (notice === 'consent' && query.data?.status !== 'ready'));
    const needsSetup = consentRequired || (notice === 'missing' && query.data?.status === 'missing');
    return { confirm, handleError, clearSetup, needsSetup, consentRequired, canManage: query.data?.canManage ?? canManage };
}
