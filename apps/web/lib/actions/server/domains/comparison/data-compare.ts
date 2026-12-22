import { ActionError, type ActionContext } from '@dory/actions';
import { TableComparisonError, type TableComparisonSnapshot } from '@dory/drivers/types';

import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { compareSnapshots, planComparison } from '@/lib/data-compare/compare';
import { compareEndpoints, dataCompareInput, dataComparePlan, dataCompareResult, type DataCompareEndpoint } from '@/lib/data-compare/schema';

import { defineWebAction } from '../../define-web-action';
import { readConnection, readData } from '../../policies';
import type { WebActionServices } from '../../types';

const active = new Set<string>();

function comparisonFailure(reason: string, message: string, status: number) {
    return new ActionError(status === 400 ? 'ACTION_INPUT_INVALID' : 'ACTION_EXECUTION_FAILED', message, { status, details: { reason } });
}

async function withSnapshots<T>(
    ctx: ActionContext<WebActionServices>,
    { source, target }: { source: DataCompareEndpoint; target: DataCompareEndpoint },
    run: (source: TableComparisonSnapshot, target: TableComparisonSnapshot, signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
    if (source.connectionId === target.connectionId && source.database === target.database && source.table === target.table) {
        throw comparisonFailure('SameTable', 'Select two different tables.', 400);
    }
    const key = JSON.stringify([ctx.organizationId, ctx.userId]);
    if (active.has(key) || active.size >= 4) throw comparisonFailure('Busy', 'The data comparison service is busy.', 429);
    active.add(key);
    const timeout = AbortSignal.timeout(25_000);
    const requestSignal = ctx.services.req?.signal;
    const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
    let left: TableComparisonSnapshot | undefined;
    let right: TableComparisonSnapshot | undefined;
    try {
        const pools = await Promise.all([source, target].map(item => ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, item.connectionId)));
        signal.throwIfAborted();
        const [first, second] = pools.map(pool => pool.entry.instance.capabilities.tableComparison);
        if (!first || !second) throw new TableComparisonError('UnsupportedServer');
        left = await first.openSnapshot(source, signal);
        right = await second.openSnapshot(target, signal);
        return await run(left, right, signal);
    } catch (error) {
        if (requestSignal?.aborted) throw comparisonFailure('Canceled', 'Data comparison canceled.', 499);
        if (timeout.aborted || (error && typeof error === 'object' && 'code' in error && error.code === 'PROTOCOL_SEQUENCE_TIMEOUT')) {
            throw comparisonFailure('Timeout', 'Data comparison timed out.', 408);
        }
        if (error instanceof TableComparisonError) {
            throw comparisonFailure(error.code, 'The selected objects or columns cannot be compared.', 400);
        }
        // Driver errors may contain SQL and data values. Do not return or audit them.
        throw comparisonFailure('ReadFailed', 'Could not read the selected tables.', 400);
    } finally {
        right?.close();
        left?.close();
        active.delete(key);
    }
}

const permissions = [...readConnection, ...readData];
const actors = ['user' as const];
const scopes = ['query:read'];
const inputSummary = (raw: unknown) => {
    const run = dataCompareInput.safeParse(raw);
    if (run.success) {
        const { source, target, limit, columns } = run.data;
        return { source, target, limit, columnCount: columns.length };
    }
    const plan = compareEndpoints.safeParse(raw);
    return plan.success ? plan.data : null;
};

export const dataComparePlanAction = defineWebAction({
    id: 'comparison.dataPlan',
    domain: 'comparison',
    kind: 'query',
    risk: 'read',
    inputSchema: compareEndpoints,
    outputSchema: dataComparePlan,
    permissions,
    actors,
    scopes,
    audit: { sourceByActor: { user: 'user_data_comparison' }, inputSummary },
    handler: (ctx, input) => withSnapshots(ctx, input, planComparison),
});

export const dataCompareRunAction = defineWebAction({
    id: 'comparison.dataRun',
    domain: 'comparison',
    kind: 'query',
    risk: 'read',
    inputSchema: dataCompareInput,
    outputSchema: dataCompareResult,
    permissions,
    actors,
    scopes,
    audit: {
        sourceByActor: { user: 'user_data_comparison' },
        inputSummary,
        outputSummary: ({ coverage, scannedSource, scannedTarget, sourceOnly, targetOnly, changed }) => ({
            coverage,
            scannedSource,
            scannedTarget,
            sourceOnly,
            targetOnly,
            changed,
        }),
    },
    handler: (ctx, input) => withSnapshots(ctx, input, (source, target, signal) => compareSnapshots(source, target, input.columns, input.limit, signal)),
});
