import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import type { ChatMessageRecord } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { SharedWorkEntry } from '@dory/shared/types/report-grant';
import { chartAxis, chartNumber, chartSeries, readStoredChart } from '@dory/shared/utils/chat-chart';
import { z } from 'zod';

import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';
import { resolveOrganizationAccess, type OrganizationAccess } from './authz';
import { shareDenied } from './share-delivery';

const unsafe =
    /(?:\b(?:select|truncate|alter|drop|grant|rollback|execute|describe)\s+|\b(?:insert\s+into|delete\s+from|update\s+\S+\s+set|create\s+table|SQLSTATE|traceback|stack trace|syntaxerror|error code|error message|failed query|sql error)\b|\berror\s*[:(]|dory:\/\/|\b(?:artifact|attachment|run|snap|doc)_[\w-]+|https?:\/\/|\bpassword\s*[=:]|bearer\s+|错误详情|附件[:：])/i;

function safeText(text: string) {
    const cleaned = text
        .replace(/```[\s\S]*?(?:```|$)/g, '')
        .replace(/~~~[\s\S]*?(?:~~~|$)/g, '')
        .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
        .trim();
    return !cleaned || cleaned.length > 8000 || unsafe.test(cleaned) ? null : cleaned;
}

/** Only human-readable messages and individual chart series can enter a Work snapshot. */
export function workShareEntries(messages: Pick<ChatMessageRecord, 'id' | 'role' | 'parts'>[]) {
    const entries: Array<SharedWorkEntry & { id: string }> = [];
    for (const message of messages) {
        if (message.role !== 'user' && message.role !== 'assistant') continue;
        const add = (role: SharedWorkEntry['role'], value: string) => {
            const text = safeText(value);
            if (text)
                entries.push({
                    id: createHash('sha256')
                        .update(JSON.stringify([message.id, role, text]))
                        .digest('hex'),
                    role,
                    text,
                });
        };
        const text: string[] = [];
        for (const part of message.parts) {
            if (part.type === 'text' && typeof part.text === 'string') text.push(part.text);
            if (message.role !== 'assistant') continue;
            const final = z.object({ type: z.literal('tool-finishAnalysis'), output: z.object({ ok: z.literal(true), finalAnswer: z.string() }) }).safeParse(part);
            if (final.success) text.splice(0, text.length, final.data.output.finalAnswer);
            const chart = readStoredChart(part);
            if (!chart || chart.data.length > 100) continue;
            const x = chartAxis(chart);
            if (!x) continue;
            for (const series of chartSeries(chart)) {
                const values = chart.data.flatMap(row => {
                    const label = row[x],
                        value = chartNumber(row[series.key]);
                    return (typeof label === 'string' || typeof label === 'number') && value !== null ? [`${label} · ${value}`] : [];
                });
                if (values.length) add('result', [chart.title, series.label ?? series.key, ...values].filter(Boolean).join('\n'));
            }
        }
        add(message.role, text.join('\n'));
    }
    return [...new Map(entries.map(item => [item.id, item])).values()];
}

function canShareWork(access: OrganizationAccess | null) {
    return Boolean(access?.isMember && access.permissions.work?.read && access.permissions.work.write && access.permissions.exports.run);
}

async function checkSource(db: DBService, organizationId: string, userId: string, chatId: string) {
    const session = await db.chat.readSession({ organizationId, userId, sessionId: chatId });
    if (!session || session.archivedAt || session.type !== 'global') throw shareDenied();
}

export async function sharedWork(db: DBService, access: OrganizationAccess, shareId: string) {
    if (!access.isMember || !access.permissions.work?.read) throw shareDenied();
    const live = await resolveOrganizationAccess(access.organizationId, access.userId);
    if (!live?.isMember || !live.permissions.work?.read || live.userId !== access.userId || live.organizationId !== access.organizationId) throw shareDenied();
    const grant = await db.reportShares.workShare({ organizationId: access.organizationId, userId: access.userId, shareId });
    if (!grant || !canShareWork(await resolveOrganizationAccess(access.organizationId, grant.userId))) throw shareDenied();
    await checkSource(db, access.organizationId, grant.userId, grant.chatId);
    return { id: grant.id, title: grant.title, entries: grant.entries, ask: grant.ask && live.permissions.work.write, expiresAt: grant.expiresAt };
}

const create = z
    .object({
        title: z.string().trim().min(1).max(160),
        kind: z.enum(['member', 'organization']),
        email: z.string().trim().email().max(254).optional(),
        ask: z.boolean(),
        entryIds: z.array(z.string().length(64)).min(1).max(50),
    })
    .strict();
export async function workShareOperation(db: DBService, access: OrganizationAccess, chatId: string, method: string, raw?: unknown) {
    if (!canShareWork(access)) throw shareDenied();
    const { organizationId, userId } = access;
    const target = { organizationId, userId, chatId };
    await checkSource(db, organizationId, userId, chatId);
    if (method === 'DELETE') {
        const { shareId } = z.object({ shareId: z.string().uuid() }).strict().parse(raw);
        await db.reportShares.revokeWorkShare({ ...target, shareId });
        return { ok: true };
    }
    const entries = workShareEntries(await db.chat.listMessages({ organizationId, userId, sessionId: chatId }));
    if (method === 'GET') return { entries, shares: await db.reportShares.listWorkShares(target) };
    requireWorkReportStage('P4');
    const input = create.parse(raw);
    const chosen = entries.filter(e => input.entryIds.includes(e.id)).map(({ role, text }) => ({ role, text }));
    if (chosen.length !== input.entryIds.length || chosen.length > 50) throw new DatabaseError('Work changed. Review your selection.', 409);
    const member = input.kind === 'member' && input.email ? await db.reportShares.member(organizationId, input.email) : null;
    if (input.kind === 'member') {
        const reader = member && (await resolveOrganizationAccess(organizationId, member.userId));
        if (!reader?.isMember || !reader.permissions.work?.read) throw shareDenied();
    } else if (input.email) throw shareDenied();
    return db.reportShares.createWorkShare({
        ...target,
        memberId: member?.id ?? null,
        title: input.title,
        entries: chosen,
        ask: input.ask,
        expiresAt: new Date(Date.now() + 7 * 86400000),
    });
}

export function workSharesHttp(req: NextRequest, chatId: string) {
    return withOrganizationMember(async ({ db, access }) => {
        try {
            if (!access || (req.method !== 'GET' && req.headers.get('content-type')?.split(';')[0] !== 'application/json')) throw shareDenied();
            return Response.json(await workShareOperation(db, access, chatId, req.method, req.method === 'GET' ? undefined : await req.json()), {
                headers: { 'Cache-Control': 'private, no-store' },
            });
        } catch (error) {
            return Response.json(
                { error: 'Work share unavailable.' },
                { status: error instanceof DatabaseError ? error.code : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 500 },
            );
        }
    })(req);
}
