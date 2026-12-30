import { z } from 'zod';

export const TASKS_MIN_HOST = '0.46.2';
export const PREPARE_BATCH = 'prepareBatch';
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/);
export const mutationPolicy = z.strictObject({
    approval: z.enum(['always', 'inherit']),
    verify: name.optional(),
    batch: z.strictObject({ planner: name, description: z.string().trim().min(1).max(1024) }).optional(),
});

const id = z.string().min(1).max(1024);
const input = z.record(name, z.union([z.string().max(4096), z.boolean(), z.number(), z.null()]));
export const batchPlan = z
    .strictObject({
        action: name,
        options: input.optional(),
        ids: z.array(id).min(1).max(100000).optional(),
        selector: input.optional(),
    })
    .refine(p => !!p.ids !== !!p.selector);
export const batchPageRequest = z.strictObject({ plan: batchPlan, cursor: z.string().max(4096).optional() });
// A planner can propose one uniform mutation, never a command or a connection.
// Time offsets are resolved once per approval and are visible in the preview.
export const batchMutation = z.discriminatedUnion('method', [
    z.strictObject({ method: z.literal('delete'), table: id }),
    z
        .strictObject({
            method: z.literal('update'),
            table: id,
            values: z.record(id, z.json()),
            timeOffsetsMs: z.record(name, z.int().nonnegative().max(86400000000000)).optional(),
        })
        .refine(m => Object.keys(m.values).length + Object.keys(m.timeOffsetsMs ?? {}).length > 0 && Object.keys(m.timeOffsetsMs ?? {}).every(k => !Object.hasOwn(m.values, k))),
]);
const batchItem = z.union([z.strictObject({ id, version: z.union([id, z.int().nonnegative()]) }), z.strictObject({ id, warning: name })]);
export const batchPage = z.strictObject({ mutation: batchMutation, items: z.array(batchItem).max(1000), cursor: z.string().min(1).max(4096).nullable() });
export const taskCommand = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('prepare'), plan: batchPlan }),
    z.strictObject({ op: z.literal('status'), page: z.int().nonnegative().max(2000).default(0) }),
    z.strictObject({ op: z.literal('stop'), id: z.uuid() }),
    z.strictObject({ op: z.literal('confirm'), id: z.uuid(), offset: z.int().nonnegative() }),
    z.strictObject({ op: z.literal('history') }),
    z.strictObject({ op: z.literal('retry'), id: z.uuid() }),
]);
export type TaskCommand = z.input<typeof taskCommand>;
export type BatchPlan = z.infer<typeof batchPlan>;
export type BatchPage = z.infer<typeof batchPage>;
export type BatchOutcome = 'success' | 'unchanged' | 'skipped' | 'failed' | 'unknown';
export type BatchSummary = Record<BatchOutcome, number> & {
    id: string;
    action: string;
    status: 'scanning' | 'ready' | 'running' | 'stopping' | 'stopped' | 'done' | 'failed';
    total: number;
    complete: boolean;
    offset: number;
    end: number;
    inFlight: boolean;
    remaining: number;
};
export type BatchView = BatchSummary &
    Pick<BatchPlan, 'options' | 'selector'> & {
        mutation?: BatchPage['mutation'];
        items: { id: string; warning?: string; outcome?: BatchOutcome }[];
    };
export type TaskHistory = { id: string; time: string; action: string; status: string; total?: number; success?: number; unknown?: number };
export type TaskResponse<T extends TaskCommand> = T extends { op: 'status' }
    ? { revision: string; task: BatchView | null }
    : T extends { op: 'history' }
      ? TaskHistory[]
      : T extends { op: 'confirm' | 'stop' }
        ? BatchSummary
        : { id: string };
