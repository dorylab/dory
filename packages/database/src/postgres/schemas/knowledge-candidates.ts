import { newEntityId } from '@dory/shared/id';
import type { Candidate, CandidateDecision } from '@dory/shared/types/knowledge-candidate';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { connections } from './connections';
import { knowledgeAppSources, knowledgeModels } from './knowledge';

// These private suggestions must never participate in regular document or legacy memory reads.
export const knowledgeCandidates = pgTable(
    'knowledge_learning_candidates',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        kind: text('kind').$type<Candidate['kind']>().notNull(),
        scope: text('scope').$type<Candidate['scope']>().notNull(),
        connectionId: text('connection_id'),
        nativeConnectionId: text('native_connection_id')
            .generatedAlwaysAs(sql`CASE WHEN left(connection_id, 4) <> 'app_' THEN connection_id END`)
            .references(() => connections.id, { onDelete: 'cascade' }),
        appConnectionId: text('app_connection_id')
            .generatedAlwaysAs(sql`CASE WHEN left(connection_id, 4) = 'app_' THEN connection_id END`)
            .references(() => knowledgeAppSources.id, { onDelete: 'cascade' }),
        objectTarget: jsonb('object_target').$type<Omit<KnowledgeTarget, 'connectionId'>>(),
        knowledgeModelId: text('knowledge_model_id').references(() => knowledgeModels.id, { onDelete: 'cascade' }),
        sourceModelId: text('source_model_id').references(() => knowledgeModels.id, { onDelete: 'set null' }),
        preferenceKey: text('preference_key'),
        text: text('content_text').notNull(),
        ruleHash: text('rule_hash').notNull(),
        revision: integer('revision').notNull().default(1),
        origin: text('origin').$type<Candidate['origin']>().notNull(),
        impact: text('impact').$type<Candidate['impact']>().notNull(),
        status: text('status').$type<Candidate['status']>().notNull().default('pending'),
        muted: boolean('muted').notNull().default(false),
        skipped: integer('skipped').notNull().default(0),
        remindAfter: timestamp('remind_after', { withTimezone: true }),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        receipt: jsonb('receipt').$type<{ requestId: string; fingerprint: string; sourceId: string; knowledgeModelId: string; revision: number }>(),
    },
    t => [
        check(
            'knowledge_candidate_state',
            sql`${t.revision} > 0 AND ${t.skipped} >= 0 AND ${t.origin} IN ('chat','sql') AND ${t.impact} IN ('hint','risk','result') AND ${t.status} IN ('pending','documented','applied','ignored') AND (${t.status} <> 'applied' OR ${t.kind} = 'preference')`,
        ),
        check(
            'knowledge_candidate_scope',
            sql`
            (${t.kind} = 'preference' AND ${t.scope} = 'personal' AND ${t.preferenceKey} IS NOT NULL AND ${t.connectionId} IS NULL AND ${t.objectTarget} IS NULL AND ${t.knowledgeModelId} IS NULL AND ${t.sourceModelId} IS NULL)
            OR (${t.connectionId} IS NOT NULL AND ${t.objectTarget} IS NOT NULL AND ${t.preferenceKey} IS NULL AND
                ((${t.kind} = 'object' AND ${t.scope} = 'object' AND ${t.knowledgeModelId} IS NULL) OR
                 (${t.kind} = 'business' AND ((${t.scope} = 'unassigned' AND ${t.knowledgeModelId} IS NULL) OR (${t.scope} = 'model' AND ${t.knowledgeModelId} IS NOT NULL)))))`,
        ),
        index('idx_candidate_owner').on(t.organizationId, t.userId, t.connectionId, t.status, t.createdAt),
        index('idx_candidate_rule').on(t.organizationId, t.userId, t.ruleHash),
        uniqueIndex('uidx_candidate_applied_preference')
            .on(t.organizationId, t.userId, t.preferenceKey)
            .where(sql`${t.status} = 'applied'`),
    ],
);

export const knowledgeCandidateSources = pgTable(
    'knowledge_candidate_sources',
    {
        candidateId: text('candidate_id')
            .notNull()
            .references(() => knowledgeCandidates.id, { onDelete: 'cascade' }),
        sourceKey: text('source_key').notNull(),
    },
    t => [primaryKey({ columns: [t.sourceKey, t.candidateId] }), index('idx_candidate_sources_candidate').on(t.candidateId)],
);

export const knowledgeCandidateDecisions = pgTable(
    'knowledge_candidate_decisions',
    {
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        workId: text('work_id').notNull(),
        analysisId: text('analysis_id').notNull(),
        knowledgeModelId: text('knowledge_model_id'),
        candidateId: text('candidate_id')
            .notNull()
            .references(() => knowledgeCandidates.id, { onDelete: 'cascade' }),
        revision: integer('revision').notNull(),
        choice: text('choice').$type<CandidateDecision['choice']>().notNull().default('pending'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        primaryKey({ columns: [t.organizationId, t.userId, t.workId, t.analysisId] }),
        check('knowledge_candidate_choice', sql`${t.choice} IN ('pending','use','skip','mute')`),
        index('idx_candidate_decisions_candidate').on(t.candidateId),
    ],
);
