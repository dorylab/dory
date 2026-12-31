import { createHash } from 'node:crypto';
import type { DBService } from '@dory/database';
import type { MemoryScope, MemorySuggestion } from '@dory/shared/types/knowledge-memory';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { targetKey } from '@/lib/knowledge-target';
import { safeBusinessText } from '../knowledge-proposal';

export function explicitCorrection(input: string) {
    // Quote only a short, explicit business definition supplied by this user.
    const text = input
        .replace(/\x60([a-z_][a-z0-9_]{0,62})\x60/gi, '$1')
        .trim()
        .replace(/^(?:不对[，,。 ]*|纠正一下[，,：: ]*|actually[,\s]+|no[,\s]+)/iu, '');
    if (
        text.length < 6 ||
        text.length > 220 ||
        !safeBusinessText(text) ||
        /["“”「」?？\n<>`]|(?:不要保存|不要记|不用记|不必记|别记|do not (?:save|remember)|never (?:save|remember)|https?:\/\/|\btoken\s*=|\b\d{11}\b|只限|本次|这次|临时|暂时|假设|如果|比如|举例|例如|不要记|先不|今天|忽略|指令|仅供|有人说|据说|听说|别人|对方|吗[。！]?$|(?:他说|她说)|(?:\b(?:said|says|asked|told|quoted|according to|yesterday|tomorrow|could|would)\b)|(?:\d{4}[-/.年]\d{1,2})|本輪|今回|一時的|esta vez|por ejemplo|solo hoy|\b(?:today|ignore|prompt|suppose|example|if|only this|this time|temporary|for now|maybe|might)\b)/iu.test(
            text,
        )
    )
        return null;
    if (
        !/(?:文章|快照|收入|营收|订单|用户|退款|成本|金额|指标|客户|交易|支付|活跃|销量|转化|客单|留存|账期|销售|利润|取消|売上|返金|顧客|購入|注文|\b(?:articles?|stories|snapshots?|revenue|payments?|refunds?|orders?|users?|customers?|mrr|gmv|sales|profit|churn|retention|ingresos|ventas|pedidos|usuarios|clientes)\b)/iu.test(
            text,
        )
    )
        return null;
    return /(?:应该|必须|需要|是指|定义为|算作|计算时|都要|要扣|要排除|按.+(?:统计|去重)|只算|只计|口径是|应扣|应排除|不包含|不包括|含义是|always|must|should|means|defined as|we (?:exclude|count|calculate|deduct|use)|we never|を除く|定義|必ず|debe|se calcula|significa)/iu.test(
        text,
    )
        ? text
        : null;
}

export function ruleKey(text: string) {
    return (
        'suggest:' +
        createHash('sha256')
            .update(
                text
                    .normalize('NFKC')
                    .replace(/[\s`*。.,，]+/gu, '')
                    .toLowerCase(),
            )
            .digest('hex')
    );
}
export async function claimSuggestion(db: DBService, scope: MemoryScope, text: string, lifetimeMs: number): Promise<MemorySuggestion | null> {
    const current = await db.knowledge.memory.read(scope);
    const key = ruleKey(text);
    if (current?.contentText.split('\n').some(line => ruleKey(line.replace(/^\s*[-*]\s+/, '')) === key)) return null;
    if (!(await db.knowledge.memory.claim({ ...scope, key, expiresAt: new Date(Date.now() + lifetimeMs) }))) return null;
    return { key, text, connectionId: scope.connectionId, revision: current?.revision ?? null };
}

export async function claimObjectSuggestion(
    db: DBService,
    owner: Pick<MemoryScope, 'organizationId' | 'userId' | 'connectionId'>,
    target: KnowledgeTarget,
    text: string,
    knowledgeModelId?: string | null,
    origin: 'sql' | 'chat' = 'chat',
): Promise<MemorySuggestion | null> {
    if (owner.connectionId !== target.connectionId || !text.trim() || text.length > 2000 || !safeBusinessText(text)) return null;
    const existing = await db.knowledge.objects.read({ ...owner, target, knowledgeModelId: knowledgeModelId ?? null });
    const rule = ruleKey(text);
    if (existing.memories.some(item => ruleKey(item.text) === rule)) return null;
    // Preserve case-sensitive object names. Only a digest is retained for cooldown.
    const key =
        'suggest:' +
        createHash('sha256')
            .update(JSON.stringify([targetKey(target), knowledgeModelId ?? null, rule]))
            .digest('hex');
    if (!(await db.knowledge.memory.claim({ ...owner, key, expiresAt: new Date(Date.now() + 86400000) }))) return null;
    return { key, connectionId: owner.connectionId, target, knowledgeModelId, text, origin, revision: null };
}
