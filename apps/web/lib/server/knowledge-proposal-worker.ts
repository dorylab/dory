import 'server-only';

import type { DBService } from '@dory/database';
import { NextRequest } from 'next/server';
import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { resolveAiLanguageModel } from '@/lib/ai/execution/resolver';
import { generateStructuredJson } from '@/lib/ai/structured-output';
import { isAiSetupError } from '@/lib/ai/errors';
import { refreshMaintenance } from './maintenance';
import { taskAccess } from './knowledge-document-generation-worker';
import { proposalAnswerSchema, changesForProposal, extractKnowledgeProposals, safeBusinessText, type ProposalCandidate } from './knowledge-proposal';
import { proposalAccess, taskContext } from './knowledge-writeback-access';

// Credentials never enter the queue. When a cloud session is lost after a restart,
// a signed-in retry supplies a fresh request without replaying the analysis.
const state = globalThis as typeof globalThis & { doryProposalRequests?: Map<string, NextRequest> };
const pending = (state.doryProposalRequests ??= new Map<string, NextRequest>());
const runners = new WeakMap<DBService, { requested: boolean }>();

export function wakeProposals(db: DBService, id?: string, request?: Request) {
    if (id && request) {
        const headers = new Headers();
        for (const name of ['cookie', 'authorization', 'x-dory-organization-id']) {
            const value = request.headers.get(name);
            if (value) headers.set(name, value);
        }
        const bound = new NextRequest(request.url, { headers });
        pending.set(id, bound);
        setTimeout(() => {
            if (pending.get(id) === bound) pending.delete(id);
        }, 180000).unref?.();
    }
    const current = runners.get(db);
    if (current) {
        current.requested = true;
        return;
    }
    const runner = { requested: false };
    runners.set(db, runner);
    void drain(db)
        .catch(() => console.error('[knowledge-proposal] Worker interrupted.'))
        .finally(() => {
            runners.delete(db);
            if (runner.requested) wakeProposals(db);
            else refreshMaintenance('knowledge');
        });
}

async function drain(db: DBService) {
    const store = db.knowledge.writeback;
    for (;;) {
        const task = await store.claim({ leaseMs: 240000 });
        if (!task) return;
        const { id, handoff } = task;
        const leaseToken = task.leaseToken!;
        const req = pending.get(id);
        pending.delete(id);
        try {
            const { organizationId, userId, chatId, evidence } = handoff;
            const owner = { organizationId, userId };
            const ctx = taskContext.parse(task.context);
            const access = await taskAccess(db, organizationId, userId, req);
            const targets = await proposalAccess(db, owner, access, handoff, task.context);
            const messages = await db.chat.listMessages({ ...owner, sessionId: chatId });
            const index = messages.findIndex(m => m.id === handoff.messageId && m.role === 'user');
            if (index < 0) throw new Error('ACCESS_DENIED');
            const previous = messages.slice(0, index);
            const source = previous.find(m => m.id === evidence.sourceMessageId && m.role === 'assistant');
            const question = source
                ? previous
                      .slice(0, previous.indexOf(source))
                      .reverse()
                      .find(m => m.role === 'user')
                : null;
            const candidates: ProposalCandidate[] = [];
            for (const change of changesForProposal(evidence)) {
                const { result, title } = evidence.items[change.itemIndex];
                for (const model of targets.get(result.connectionId) ?? []) {
                    if (candidates.length >= 12) break;
                    const matches = await db.knowledge.searchKnowledgeSources({
                        organizationId,
                        knowledgeModelId: model.id,
                        connectionId: result.connectionId,
                        query: [title, ...change.columns].join(' ').slice(0, 240),
                        limit: 3,
                    });
                    for (const match of matches) {
                        if (candidates.length >= 12) break;
                        const doc = await db.knowledge.getKnowledgeSource({ organizationId, knowledgeModelId: model.id, id: match.id });
                        if (doc.systemRole || !doc.currentRevision || !safeBusinessText(match.excerpt) || !safeBusinessText(doc.fileName)) continue;
                        candidates.push({
                            itemIndex: change.itemIndex,
                            knowledgeModelId: model.id,
                            sourceId: doc.id,
                            revision: doc.currentRevision,
                            title: doc.fileName,
                            excerpt: match.excerpt.slice(0, 700),
                        });
                    }
                }
            }
            const proposals = await extractKnowledgeProposals({
                evidence,
                locale: ctx.locale,
                question: getChatResponseText(question?.parts),
                explanation: getChatResponseText(messages[index].parts),
                candidates,
                generate: async (instructions, prompt) => {
                    const ai = await resolveAiLanguageModel({
                        role: 'chat',
                        traceIdentity: { userId, sessionId: chatId },
                        db,
                        req,
                        organizationId,
                        workModelConfigId: ctx.workModelConfigId ?? null,
                        workModelId: ctx.workModelId,
                    });
                    if ((ctx.model && ai.modelName !== ctx.model) || (ctx.provider && ai.providerKey !== ctx.provider)) throw new Error('WORK_MODEL_UNAVAILABLE');
                    const response = await generateStructuredJson({
                        schema: proposalAnswerSchema,
                        strictText: true,
                        model: ai.model,
                        instructions,
                        prompt,
                        timeoutMs: 120_000,
                        maxOutputTokens: 4000,
                        context: { organizationId, userId, feature: 'knowledge_proposal', model: ai.modelName, provider: ai.providerKey, gateway: ai.gateway },
                    });
                    return JSON.stringify(response);
                },
            });
            await store.complete({ id, leaseToken, proposals });
        } catch (error) {
            const code = error instanceof Error ? error.message : '';
            const reason =
                isAiSetupError(error) || code === 'WORK_MODEL_UNAVAILABLE'
                    ? 'WORK_MODEL_UNAVAILABLE'
                    : /AUTH_REQUIRED|unauthorized|cloud AI proxy/i.test(code)
                      ? 'AUTH_REQUIRED'
                      : code === 'ACCESS_DENIED' || code.includes('unavailable in the current scope')
                        ? 'ACCESS_DENIED'
                        : 'GENERATION_FAILED';
            await store.fail({ id, leaseToken, error: reason });
        }
    }
}
