import { isAiConsentError, isAiSetupError } from '@/lib/ai/errors';
import { WORK_MODEL_UNAVAILABLE } from '@/lib/work-documents/model-selection';
import { actorConnectionIds } from '@/lib/server/knowledge-access';
import { z } from 'zod';

import { ActionError, type ActionContext } from '@dory/actions';
import type { Locale } from '@dory/i18n/routing';
import type { ColumnInput } from '@dory/shared';
import type { WebActionServices } from '../../types';

export function rethrowAiSetupError(error: unknown) {
    if (isAiConsentError(error)) throw new ActionError('ACTION_EXECUTION_FAILED', 'AI_GUEST_CONSENT_REQUIRED', { status: 403 });
    if (isAiSetupError(error)) throw new ActionError('ACTION_EXECUTION_FAILED', WORK_MODEL_UNAVAILABLE, { status: 409 });
}

export const columnInputSchema = z.object({
    name: z.string().min(1),
    type: z.string().optional(),
    comment: z.string().nullable().optional(),
    defaultValue: z.string().nullable().optional(),
    nullable: z.boolean().optional(),
});

export type AiActionContext = ActionContext<WebActionServices>;

export type SchemaColumnsInput = {
    connectionId?: string | null;
    columns: ColumnInput[];
    database?: string | null;
    table?: string | null;
    model?: string | null;
    catalog?: string | null;
    dbType?: string | null;
};

export function normalizeLocale(locale?: string | null): Locale {
    const normalized = locale?.toLowerCase() ?? '';
    if (normalized.startsWith('zh')) return 'zh';
    if (normalized.startsWith('ja')) return 'ja';
    if (normalized.startsWith('es')) return 'es';
    return 'en';
}

export async function assertDesktopAnalysisConnection(ctx: AiActionContext, input: { connectionId?: unknown }) {
    if (ctx.runtime !== 'desktop') return;
    const inputId = typeof input.connectionId === 'string' ? input.connectionId.trim() : null;
    const connectionId = inputId || ctx.currentConnectionId;
    const conflictingIds = inputId && ctx.currentConnectionId && inputId !== ctx.currentConnectionId;
    const allowed = actorConnectionIds(ctx.actor.metadata);
    if (
        !connectionId ||
        conflictingIds ||
        !ctx.access.permissions.data?.read ||
        (allowed && !allowed.includes(connectionId)) ||
        !(await ctx.services.db.connections.getById(ctx.organizationId, connectionId))
    ) {
        throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Data source access is required for this analysis.');
    }
}
