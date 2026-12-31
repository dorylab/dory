import type { DBService } from '@dory/database';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { extractExperience, fallbackExperience, type ExperienceInput } from './extract';
import { memoryFeatures } from './features';

type Source = {
    connectionId?: string;
    target?: KnowledgeTarget;
    databases?: string[];
    knowledgeModelId?: string;
    ambiguous?: boolean;
    messageId: string;
    useModel: boolean;
};

export async function captureCorrection(db: DBService, input: ExperienceInput, source: Source) {
    const learned = source.useModel ? await extractExperience(input) : fallbackExperience(input.text);
    if (!learned || input.signal?.aborted) return;
    const personal = learned.kind === 'preference';
    if (personal && !memoryFeatures.preferences) return;
    if (!personal && (!source.connectionId || source.ambiguous || (source.target && source.target.connectionId !== source.connectionId))) return;
    let target = source.target;
    if (learned.kind === 'object' && source.connectionId) {
        // Never turn a constraint on one table or database into a connection-wide rule.
        if (/数据库|データベース|base de datos|\bdatabase\b/iu.test(learned.text)) {
            const database = target?.database ?? (source.databases?.length === 1 ? source.databases[0] : undefined);
            if (!database) return;
            target = { connectionId: source.connectionId, database, schema: null, table: null, ...(target?.catalog && { catalog: target.catalog }) };
        } else if (!target?.table && /这(?:张|个)?表|该表|分区|テーブル|パーティション|esta tabla|partici[oó]n|\b(?:this table|partition)\b/iu.test(learned.text)) return;
    }
    const candidate = await db.knowledge.candidates.capture({
        ...learned,
        organizationId: input.organizationId,
        userId: input.userId,
        sourceKey: 'work:' + source.messageId,
        origin: 'chat',
        connectionId: personal ? null : (source.connectionId ?? null),
        knowledgeModelId: personal ? null : (source.knowledgeModelId ?? null),
        target: personal ? null : (target ?? null),
    });
    return candidate.status === 'pending' ? candidate.id : undefined;
}
