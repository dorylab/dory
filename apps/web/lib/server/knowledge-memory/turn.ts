import { createHash } from 'node:crypto';
import type { DBService } from '@dory/database';
import type { MemoryDocument } from '@dory/shared/types/knowledge-memory';
import { translate } from '@dory/i18n/translate';
import type { DefinitionSource, DefinitionReview } from '../knowledge-definition-review';
import { memoryPrompt, readMemoryContext, type MemoryReadScope } from './context';

type Locale = Parameters<typeof translate>[0];
type Review = (sources: DefinitionSource[], connectionId: string) => Promise<string | null>;

// Keep private data request-local. In particular, do not return memory in a schema
// tool result: those results are persisted, replayed and sometimes shared.
export function createTurnMemory(db: DBService, scope: Omit<MemoryReadScope, 'connectionId'>, locale: Locale) {
    const sources = new Map<string, Promise<MemoryDocument[]>>();
    const ready = new Map<string, MemoryDocument[]>();
    const seen = new Set<string>();
    const pending = new Map<string, Promise<string | null>>();
    const choices = new Map<string, string>();
    function load(connectionId: string) {
        if (!sources.has(connectionId)) {
            const lookup = readMemoryContext(db, { ...scope, connectionId }).then(docs => {
                ready.set(connectionId, docs);
                return docs;
            });
            sources.set(connectionId, lookup);
        }
        return sources.get(connectionId)!;
    }
    async function definitions(connectionId: string) {
        const docs = await load(connectionId);
        let team = 0;
        return docs.map(
            (doc): DefinitionSource => ({
                id: 'memory:' + createHash('sha256').update(doc.id).digest('hex'),
                name: doc.knowledgeModelId ? translate(locale, 'Memory.team') + ' ' + ++team : translate(locale, 'Memory.personal'),
                rules: doc.contentText,
                revision: String(doc.revision),
                deepLink: '',
            }),
        );
    }
    let review: Review | undefined;
    return {
        definitions,
        setReviewer(callback: Review) {
            review = callback;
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
        async inspect(connectionId: string, sql: boolean) {
            const first = !sources.has(connectionId);
            const docs = await load(connectionId);
            if (!docs.length) return;
            // A schema lookup and a query can arrive in the same model step.
            if (first && docs.length > 1 && review) {
                const check = review;
                pending.set(
                    connectionId,
                    definitions(connectionId).then(list => check(list, connectionId)),
                );
            }
            const question = await pending.get(connectionId);
            if (question) choices.set(connectionId, question);
            if (sql && (choices.size || !seen.has(connectionId)))
                throw new Error('Review the connection definitions in the next step before querying. Do not run SQL until the user resolves any material conflict.');
        },
        instruction() {
            if (choices.size) return 'Do not call tools. Ask only this question now:\n' + [...choices.values()][0];
            const parts: string[] = [];
            for (const [id, docs] of ready) {
                if (!docs.length) continue;
                seen.add(id);
                parts.push('Only for connection ' + JSON.stringify(id) + ':\n' + memoryPrompt(docs));
            }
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
