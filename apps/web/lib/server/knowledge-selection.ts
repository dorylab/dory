import type { DBService } from '@dory/database';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisKnowledgeModelIds } from '@dory/shared/utils/analysis-scope';
import type { KnowledgeScope } from './knowledge-access';
import { fallbackExperience } from './knowledge-memory/extract';

export function selectedKnowledgeId(scope?: KnowledgeScope): string | undefined {
    if (!scope || scope.knowledgeMode === 'none' || scope.knowledgeMode === 'auto') return;
    const ids = getAnalysisKnowledgeModelIds(scope);
    return ids.length === 1 ? ids[0] : undefined;
}

// Keep the allowed SQL sources independent from the business definition. 'none'
// here disables the catalog tools, not the user's permitted connection notes.
export function singleKnowledgeScope(scope: KnowledgeScope): KnowledgeScope {
    const id = selectedKnowledgeId(scope);
    return id ? { ...scope, knowledgeMode: 'manual', knowledgeModelId: id, knowledgeModelIds: [id] } : { knowledgeMode: 'none', connectionIds: scope.connectionIds };
}

// A deterministic preflight needs no model or knowledge contents. Leave
// unrecognized requests to the agent's normal question/clarification flow.
export function requiresBusinessDefinition(question: string) {
    const text = question.trim().normalize('NFKC');
    if (!text || /^(?:select|with|explain|describe|desc)\s[\s\S]*\b(?:from|tables|columns|select)\b/iu.test(text)) return false;
    if (/\b(?:sum|count|avg)\s*\([^)]*\)|(?:销售额|营收|收入|订单数)(?:定义为|按|等于|=).+(?:扣除|减去|去重|统计|计算|[+\-])/iu.test(text)) return false;
    // A supplied definition needs no catalog lookup. Save it privately until
    // the author links a base. A follow-up calculation still needs a choice.
    if (fallbackExperience(text) && !/请|帮我|多少|再算|重新统计|算一下|查一下|調べて|いくつ|cuánt|\b(?:please|show|how|give|find|run|recalculate)\b/iu.test(text)) return false;
    const metric =
        /口径|业务规则|指标|销售额|成交额|营收|净收入|收入|利润|销售量|销量|留存|活跃用户|客单价|转化率|订单数|文章数量|業務定義|売上|利益|継続率|転換率|\b(?:metric|kpi|gmv|mrr|arr|arpu|dau|mau|revenue|sales|turnover|profit|retention|conversion|active users|churn|ventas|ingresos|beneficios|métricas?)\b/iu;
    const calculate =
        /统计|计算|汇总|总计|多少|趋势|增长|同比|环比|分析|算出|集計|\b(?:calculate|total|trend|how (?:much|many)|compare|monthly|weekly|count|analyze|calcular|cuánt[oa]s?|analizar)\b/iu;
    const describe = /字段|列名|表结构|数据类型|主键|索引|カラム|列名|構造|\b(?:fields?|columns?|schema|describe|structure|indexes?|ddl|columnas?|campos?)\b/iu;
    if (/(?:多少|几)(?:个)?(?:列|字段|行)(?:[?。]|$)|\b(?:number of|how many) (?:rows|fields|columns)\b/iu.test(text)) return false;
    if (describe.test(text) && !calculate.test(text)) return false;
    return metric.test(text) || (calculate.test(text) && /订单|退款|客户|付费|文章|用户|注文|\b(?:orders?|refunds?|customers?|articles?|stories|pedidos?)\b/iu.test(text));
}

export async function knowledgeChoices(
    db: DBService,
    input: { organizationId: string; scope: AnalysisScope; inherited?: boolean; allowed: string[] | null; tableConnections: string[]; question: string },
) {
    const { scope, allowed, question, tableConnections, organizationId } = input;
    if (scope.knowledgeMode === 'none' || (!input.inherited && selectedKnowledgeId(scope)) || !requiresBusinessDefinition(question)) return [];
    const candidates = scope.knowledgeMode === 'manual' ? getAnalysisKnowledgeModelIds(scope) : undefined;
    const connections = tableConnections.length ? tableConnections.filter(id => scope.connectionIds.includes(id)) : scope.connectionIds;
    if (allowed?.length === 0 || (!connections.length && (!candidates?.length || tableConnections.length))) return [];
    const models = await db.knowledge.listModels({
        organizationId,
        knowledgeModelIds: candidates,
        connectionId: connections.length === 1 ? connections[0] : undefined,
        forAnalysis: true,
    });
    return models
        .filter(
            model =>
                (!candidates || candidates.includes(model.id)) &&
                model.dataSources.length > 0 &&
                model.dataSources.every(source => !allowed || allowed.includes(source.connectionId)) &&
                (!connections.length || model.dataSources.some(source => connections.includes(source.connectionId))),
        )
        .map(({ id, name }) => ({ id, name }));
}

// Ignore cached answers and tool results preceding a scope change, including a
// switch back to the original selection. Legacy turns did not record this grant.
export function knowledgeHistoryStart(messages: { role: string; metadata?: unknown }[], key: string) {
    let start = messages.length;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]!;
        if (message.role !== 'user') continue;
        const metadata = message.metadata;
        if (!metadata || typeof metadata !== 'object' || !('knowledgeContext' in metadata) || metadata.knowledgeContext !== key) return start;
        start = i;
    }
    return 0;
}
