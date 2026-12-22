import type { QueryPlanNode, QueryPlanResult } from '@dory/drivers/types';

const LARGE_ROW_ESTIMATE = 10_000;

type FindingKind = 'TableScan' | 'IndexScan' | 'LowFilter' | 'RepeatedLookup' | 'Filesort' | 'Temporary';
export type PlanFinding = { kind: FindingKind; node: QueryPlanNode; rows?: number; severity: 'risk' | 'note' };

export function assessExecutionPlan(plan: Pick<QueryPlanResult, 'nodes' | 'truncated'>) {
    const children = new Map<string | null, QueryPlanNode[]>();
    for (const node of plan.nodes) {
        const siblings = children.get(node.parentId) ?? [];
        siblings.push(node);
        children.set(node.parentId, siblings);
    }

    function outputRows(node: QueryPlanNode): number | undefined {
        if (node.kind === 'table') return node.rowsProduced;
        const inputs = children.get(node.id);
        if (node.kind === 'join' && inputs?.length && inputs.every(input => input.kind === 'table')) return inputs.at(-1)?.rowsProduced;
        return undefined;
    }

    const findings: PlanFinding[] = [];
    for (const join of plan.nodes.filter(node => node.kind === 'join')) {
        const inputs = children.get(join.id) ?? [];
        for (const [index, node] of inputs.entries()) {
            if (node.kind !== 'table' || (node.access !== 'ref' && node.access !== 'eq_ref')) continue;
            const outerRows = inputs[index - 1]?.rowsProduced;
            if (outerRows !== undefined && outerRows >= LARGE_ROW_ESTIMATE) {
                findings.push({ kind: 'RepeatedLookup', node, rows: outerRows, severity: 'risk' });
            }
        }
    }

    const tables = plan.nodes.filter(node => node.kind === 'table');
    let incomplete = plan.truncated || tables.length === 0;
    for (const node of plan.nodes) {
        if (node.kind === 'table') {
            const rows = node.rowsExamined;
            if (!node.access || rows === undefined) incomplete = true;
            if (node.access === 'ALL' || node.access === 'index') {
                findings.push({ kind: node.access === 'ALL' ? 'TableScan' : 'IndexScan', node, rows, severity: (rows ?? 0) >= LARGE_ROW_ESTIMATE ? 'risk' : 'note' });
            } else if (rows !== undefined && rows >= LARGE_ROW_ESTIMATE && node.filtered !== undefined && node.filtered <= 10) {
                findings.push({ kind: 'LowFilter', node, rows, severity: 'risk' });
            }
        }

        if (node.filesort || node.temporary) {
            const inputs = children.get(node.id);
            const rows = inputs?.length === 1 && inputs[0] ? outputRows(inputs[0]) : undefined;
            const severity = (rows ?? 0) >= LARGE_ROW_ESTIMATE ? 'risk' : 'note';
            if (rows === undefined) incomplete = true;
            if (node.filesort) findings.push({ kind: 'Filesort', node, rows, severity });
            if (node.temporary) findings.push({ kind: 'Temporary', node, rows, severity });
        }
    }

    const needsReview = findings.some(finding => finding.severity === 'risk');
    const verdict = needsReview ? 'Review' : incomplete ? 'Inconclusive' : 'Good';
    const pointLookup =
        !incomplete && !findings.length && tables.length === 1 && tables[0]?.access === 'const' && tables[0].index && tables[0].rowsExamined === 1 ? tables[0] : undefined;
    return { verdict, pointLookup, findings: [...findings.filter(finding => finding.severity === 'risk'), ...findings.filter(finding => finding.severity === 'note')] } as const;
}
