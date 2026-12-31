import { createHash } from 'node:crypto';
import type { DBService } from '@dory/database';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisDatabases, isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { knowledgeTarget, targetKey } from '@/lib/knowledge-target';
import { conflictsWithDistinctCount } from './sql-correction';
import { memoryFeatures } from './features';
import { createRelationResolver, namedTargets, queryTargets } from './targets';
import { translate } from '@dory/i18n/translate';
import type { DefinitionSource, DefinitionReview } from '../knowledge-definition-review';
import { accessibleModels, boundedContext, objectContextLabel, readObjectContext, memoryPrompt, readMemoryContext, type ContextDocument, type MemoryReadScope } from './context';

type Locale = Parameters<typeof translate>[0];
type Review = (sources: DefinitionSource[], connectionId: string) => Promise<string | null>;
type CandidateCheck = (targets: KnowledgeTarget[], sql?: string) => Promise<string | null>;

// Keep private data request-local. In particular, do not return memory in a schema
// tool result: those results are persisted, replayed and sometimes shared.
type Selection = Pick<KnowledgeTarget, 'connectionId' | 'database' | 'catalog' | 'objectType'> & { schema?: string | null; table?: string | null };
type TurnScope = Omit<MemoryReadScope, 'connectionId' | 'targets'> & {
    analysisScope?: AnalysisScope;
    references?: Selection[];
    confirmedCount?: { target: KnowledgeTarget; column: string };
    fallback?: { connectionId: string; database?: string | null };
};

export function createTurnMemory(db: DBService, scope: TurnScope, locale: Locale) {
    const sources = new Map<string, Promise<ContextDocument[]>>();
    const models = new Map<string, Awaited<ReturnType<typeof accessibleModels>>>();
    const connections = new Map<string, Promise<{ dialect: string; database: string }>>();
    const ready = new Map<string, ContextDocument[]>();
    const seen = new Set<string>();
    const pending = new Map<string, Promise<KnowledgeTarget[]>>();
    const choices = new Map<string, string>();
    const targets = new Map<string, KnowledgeTarget>();

    let review: Review | undefined;
    let candidateCheck: CandidateCheck | undefined;
    function reviewTargets(connectionId: string): KnowledgeTarget[] {
        const known = [...targets.values()].filter(item => item.connectionId === connectionId);
        if (known.length) return known;
        const databases = getAnalysisDatabases(scope.analysisScope, connectionId);
        return [{ connectionId, database: databases?.length === 1 ? databases[0] : '', schema: null, table: null }];
    }
    function canReadModel(connectionId: string, modelId: string) {
        return models.get(connectionId)?.some(model => model.id === modelId) === true;
    }
    const resolveRelation = createRelationResolver(scope);
    let unresolved = false;

    const granted = (id: string) =>
        (!scope.allowedConnectionIds || scope.allowedConnectionIds.includes(id)) &&
        (!scope.analysisScope || (scope.analysisScope.knowledgeMode !== 'none' && scope.analysisScope.connectionIds.includes(id)));
    function source(connectionId: string) {
        let value = connections.get(connectionId);
        if (!value) {
            value = db.connections.getById(scope.organizationId, connectionId).then(r => ({ dialect: r?.connection?.type ?? '', database: r?.connection?.database ?? '' }));
            connections.set(connectionId, value);
        }
        return value;
    }

    async function rememberTarget(input: KnowledgeTarget, dialect: string, current?: KnowledgeTarget[]) {
        if (!isAnalysisDatabaseAllowed(scope.analysisScope, input.connectionId, input.database) || !input.database) return;
        const target = await resolveRelation(input, dialect);
        if (!target) {
            unresolved = true;
            return;
        }
        current?.push(target);
        const key = targetKey(target);
        if (targets.has(key)) return;
        if (targets.size >= 12) {
            unresolved = true;
            return;
        }
        targets.set(key, target);
        return target;
    }
    async function initialize(connectionId: string) {
        if (!granted(connectionId)) return [];
        const input = { ...scope, connectionId };
        const selected = await accessibleModels(db, input);
        models.set(connectionId, selected);
        const refs = (scope.references ?? []).filter(t => t.connectionId === connectionId);
        const initial: KnowledgeTarget[] = [];
        if (memoryFeatures.context && refs.length) {
            const { dialect, database } = await source(connectionId);
            if (dialect) {
                for (const ref of refs) {
                    const target = await rememberTarget(knowledgeTarget({ ...ref, database: ref.database || database }, dialect), dialect);
                    if (target) initial.push(target);
                }
            }
        }
        const docs = await readMemoryContext(db, { ...input, targets: initial }, selected);
        ready.set(connectionId, docs);
        return docs;
    }
    function load(connectionId: string) {
        if (!sources.has(connectionId)) sources.set(connectionId, initialize(connectionId));
        return sources.get(connectionId)!;
    }
    function label(doc: ContextDocument) {
        return objectContextLabel(doc, translate(locale, 'Memory.personal')) ?? translate(locale, doc.knowledgeModelId ? 'Memory.team' : 'Memory.personal');
    }
    async function definitions(connectionId: string) {
        const docs = await load(connectionId);
        return boundedContext(docs, scope.question ?? '').map(
            (doc, index): DefinitionSource => ({
                id: 'memory:' + createHash('sha256').update(doc.id).digest('hex'),
                name: label(doc) + (docs.length > 1 ? ' ' + (index + 1) : ''),
                rules: doc.contentText,
                revision: String(doc.revision),
                deepLink: '',
            }),
        );
    }

    async function discover(connectionId: string, sql: boolean, input: Record<string, unknown>, current: KnowledgeTarget[]) {
        if (!granted(connectionId) || !memoryFeatures.context) return [];
        const databases = getAnalysisDatabases(scope.analysisScope, connectionId);
        const { dialect, database: defaultDatabase } = await source(connectionId);
        if (!dialect) return [];
        const fallback = scope.fallback?.connectionId === connectionId ? scope.fallback.database : undefined;
        const database =
            typeof input.database === 'string' && input.database.trim()
                ? input.database.trim()
                : databases?.length === 1
                  ? databases[0]
                  : databases
                    ? ''
                    : (fallback ?? defaultDatabase);
        if (!database && !sql) return [];
        const refs = sql && typeof input.sql === 'string' ? await queryTargets(connectionId, database, dialect, input.sql) : namedTargets(connectionId, database, dialect, input);
        const fresh: KnowledgeTarget[] = [];
        for (const ref of refs) {
            const target = await rememberTarget(ref, dialect, current);
            if (target) fresh.push(target);
        }
        if (!current.length)
            current.push({ connectionId, database: isAnalysisDatabaseAllowed(scope.analysisScope, connectionId, database) ? database : '', schema: null, table: null });
        if (!fresh.length) return [];
        return readObjectContext(db, { ...scope, connectionId, targets: fresh }, models.get(connectionId) ?? []);
    }

    async function inspect(connectionId: string, sql: boolean, input?: Record<string, unknown>) {
        const first = !sources.has(connectionId);
        const docs = await load(connectionId);
        const previous = docs.length;
        const current: KnowledgeTarget[] = [];
        if (input) {
            const extra = await discover(connectionId, sql, input, current);
            for (const doc of extra) if (!docs.some(item => item.id === doc.id)) docs.push(doc);
            if (docs.length !== previous) seen.delete(connectionId);
        }
        if ((first || docs.length !== previous) && docs.length && review && !choices.has(connectionId)) {
            const question = await review(await definitions(connectionId), connectionId);
            if (question) choices.set(connectionId, question);
        }
        // A schema lookup may inspect tables that the final SQL never touches.
        if (sql && candidateCheck && current.length && !choices.size && granted(connectionId)) {
            const prompt = await candidateCheck(current, typeof input?.sql === 'string' ? input.sql : undefined);
            if (prompt) choices.set(connectionId, prompt);
        }
        return current;
    }

    return {
        definitions,
        canReadModel,
        setCandidateCheck(callback: CandidateCheck) {
            candidateCheck = callback;
            return [...ready.keys()].filter(granted).flatMap(reviewTargets);
        },
        setReviewer(callback: Review) {
            review = callback;
        },
        get singleTarget() {
            const tables = [...targets.values()].filter(t => t.table);
            return !unresolved && tables.length === 1 ? tables[0] : undefined;
        },
        get singleModel() {
            const selected = ready.size === 1 ? models.get([...ready.keys()][0]!) : undefined;
            return selected?.length === 1 ? selected[0]?.id : undefined;
        },
        get ambiguousTargets() {
            return unresolved || [...targets.values()].filter(t => t.table).length > 1;
        },
        get references() {
            return [...ready.values()]
                .flat()
                .filter(doc => doc.object)
                .slice(0, 8)
                .map(doc => ({ name: label(doc), excerpt: doc.contentText.slice(0, 320) }));
        },
        get singleConnection() {
            return ready.size === 1 ? [...ready.keys()][0] : undefined;
        },
        get active() {
            return Array.from(ready.values()).some(docs => docs.length);
        },
        get blocked() {
            return choices.size > 0;
        },
        async inspect(connectionId: string, sql: boolean, input?: Record<string, unknown>) {
            // Schema and query tools can run concurrently in one step. Inspect the actual
            // execution after all earlier lookups, and require a fresh model step on changes.
            const lookup = (pending.get(connectionId) ?? Promise.resolve()).then(() => inspect(connectionId, sql, input));
            pending.set(connectionId, lookup);
            const current = await lookup;
            if (sql && (choices.size || (ready.get(connectionId)?.length && !seen.has(connectionId))))
                throw new Error('Review the connection definitions in the next step before querying. Do not run SQL until the user resolves any material conflict.');
            const metric = scope.confirmedCount;
            if (sql && metric && typeof input?.sql === 'string' && current.length === 1 && targetKey(current[0]) === targetKey(metric.target)) {
                const { dialect } = await source(connectionId);
                if (await conflictsWithDistinctCount({ connectionId, dialect, database: metric.target.database }, input.sql, metric.column))
                    throw new Error('Query not executed. This aggregate contradicts the selected definition. Use the single confirmed count in the current instructions.');
            }
        },
        instruction() {
            if (choices.size) return 'Do not call tools. Ask only this question now:\n' + [...choices.values()][0];
            const parts: string[] = [];
            const limit = Math.floor(6000 / Math.max(1, [...ready.values()].filter(docs => docs.length).length));
            for (const [id, docs] of ready) {
                if (!docs.length) continue;
                seen.add(id);
                parts.push('Only for connection ' + JSON.stringify(id) + ':\n' + memoryPrompt(boundedContext(docs, scope.question ?? '', limit)));
            }
            if (parts.length)
                parts.push(
                    'For SQL based only on this context and schema, send "usedKnowledgeRefs": [], "knowledgeNotUsedReason": "No versioned asset applied". Cite only separately read assets with an exact ref and sourceVersion.',
                );
            return parts.join('\n');
        },
    };
}

export function safeDefinitionReview(review: DefinitionReview | null, locale: Locale, connectionId?: string) {
    if (!review?.options.some(o => o.id.startsWith('memory:'))) return review;
    // Revalidate private sources on every turn. Only a task-local choice marker
    // is needed in the run. The owner's live response carries the excerpts.
    return {
        ...review,
        memoryConnectionId: connectionId,
        clarification: translate(locale, 'Memory.conflict'),
        options: review.options.map(o => (o.id.startsWith('memory:') ? { ...o, quote: o.name, deepLink: '' } : o)),
    };
}

export function priorMemoryConnection(previous: unknown) {
    if (!previous || typeof previous !== 'object' || !('memoryConnectionId' in previous)) return;
    if (typeof previous.memoryConnectionId === 'string') return previous.memoryConnectionId;
}
