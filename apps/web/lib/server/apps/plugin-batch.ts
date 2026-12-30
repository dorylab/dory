import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { batchPage, type BatchOutcome, type BatchPage, type BatchPlan, type BatchSummary, type BatchView, type MutationCommand } from '@getdory/app-protocol';

type Entry = BatchPage['items'][number] & { outcome?: BatchOutcome };
export type BatchIO = {
    plan: (plan: BatchPlan, cursor?: string) => Promise<unknown>;
    write: (change: MutationCommand, stopped: () => boolean) => Promise<BatchOutcome | null>;
    checkpoint: (summary: BatchSummary) => Promise<void>;
};

export class PluginBatch {
    readonly id = randomUUID();
    readonly entries: Entry[] = [];
    readonly counts = { success: 0, unchanged: 0, skipped: 0, failed: 0, unknown: 0 };
    status: BatchSummary['status'] = 'scanning';
    offset = 0;
    complete = false;
    touched = Date.now();
    inFlight = false;
    private mutation?: BatchPage['mutation'];
    constructor(
        readonly revision: string,
        readonly plan: BatchPlan,
        readonly limit: number,
        private readonly io: BatchIO,
    ) {}
    get active() {
        return ['scanning', 'ready', 'running', 'stopping'].includes(this.status);
    }
    get stopping() {
        return this.status === 'stopping';
    }
    get end() {
        return Math.min(this.entries.length, this.offset + this.limit);
    }
    summary(): BatchSummary {
        return {
            id: this.id,
            status: this.status,
            action: this.plan.action,
            total: this.entries.length,
            complete: this.complete,
            offset: this.offset,
            end: this.end,
            ...this.counts,
            inFlight: this.inFlight,
            remaining: this.entries.length - Object.values(this.counts).reduce((a, b) => a + b, 0),
        };
    }
    view(page: number): BatchView {
        const start = (this.status === 'ready' ? this.offset : 0) + page * 50;
        return {
            ...this.summary(),
            selector: this.plan.selector,
            options: this.plan.options,
            mutation: this.mutation,
            items: this.entries
                .slice(start, Math.min(start + 50, this.status === 'ready' ? this.end : this.entries.length))
                .map(e => ({ id: e.id, outcome: e.outcome, warning: 'warning' in e ? e.warning : undefined })),
        };
    }
    private async save() {
        this.touched = Date.now();
        await this.io.checkpoint(this.summary());
    }
    private async run(fn: () => Promise<void>) {
        try {
            await this.save();
            await fn();
        } catch {
            this.status = 'failed';
        } finally {
            if (this.stopping) this.status = 'stopped';
            await this.save().catch(() => {
                this.status = 'failed';
            });
        }
    }
    private async page(plan: BatchPlan, cursor?: string) {
        const result = batchPage.parse(await this.io.plan(plan, cursor));
        // A driver cannot change the operation between pages or substitute different IDs.
        if (this.mutation && !isDeepStrictEqual(result.mutation, this.mutation)) throw Error('SNAPSHOT_CHANGED');
        this.mutation ??= result.mutation;
        if (plan.ids && (result.cursor !== null || plan.ids.length !== result.items.length || plan.ids.some((id, i) => id !== result.items[i].id))) throw Error('INVALID_REQUEST');
        return result;
    }
    private exact(ids: string[]): BatchPlan {
        return { action: this.plan.action, options: this.plan.options, ids };
    }
    scan() {
        return this.run(async () => {
            const seen = new Set<string>();
            const append = (page: BatchPage) => {
                for (const entry of page.items) {
                    if (seen.has(entry.id)) continue;
                    if (seen.size >= 100000) throw Error('RESULT_ROW_TOO_LARGE');
                    seen.add(entry.id);
                    this.entries.push(entry);
                }
            };
            if (this.plan.ids) {
                const ids = [...new Set(this.plan.ids)];
                for (let i = 0; i < ids.length; i += 50) {
                    if (this.stopping) return;
                    append(await this.page(this.exact(ids.slice(i, i + 50))));
                }
            } else {
                let cursor: string | undefined;
                const visited = new Set<string>();
                do {
                    if (this.stopping) return;
                    const page = await this.page(this.plan, cursor);
                    append(page);
                    cursor = page.cursor ?? undefined;
                    if (cursor) {
                        if (visited.has(cursor) || visited.size >= 100000) throw Error('INVALID_REQUEST');
                        visited.add(cursor);
                    }
                } while (cursor);
            }
            if (this.stopping) return;
            this.complete = true;
            this.status = this.entries.length ? 'ready' : 'done';
        });
    }
    stop() {
        if (this.status === 'ready') {
            this.status = 'stopped';
            return this.save();
        }
        if (this.active) this.status = 'stopping';
    }
    confirm(offset: number) {
        const mutation = this.mutation;
        if (!mutation || !this.complete || this.status !== 'ready' || offset !== this.offset) throw Error('INVALID_REQUEST');
        this.status = 'running';
        const end = this.end,
            confirmedAt = Date.now();
        const values =
            mutation.method === 'update'
                ? { ...mutation.values, ...Object.fromEntries(Object.entries(mutation.timeOffsetsMs ?? {}).map(([field, ms]) => [field, confirmedAt + ms])) }
                : {};
        return this.run(async () => {
            for (const entry of this.entries.slice(offset, end)) {
                if (this.stopping) return;
                let outcome: BatchOutcome | null = 'skipped';
                if ('version' in entry) {
                    const { id, version } = entry;
                    const [current] = (await this.page(this.exact([id]))).items;
                    if (this.stopping) return;
                    if ('version' in current && current.version === version) {
                        const params = { id, table: mutation.table, version };
                        const change: MutationCommand = mutation.method === 'delete' ? { method: 'delete', params } : { method: 'update', params: { ...params, values } };
                        this.inFlight = true;
                        try {
                            await this.save();
                            if (this.stopping) return;
                            try {
                                outcome = await this.io.write(change, () => this.stopping);
                            } catch (error) {
                                entry.outcome = 'unknown';
                                this.counts.unknown++;
                                throw error;
                            }
                            if (outcome === null) return;
                        } finally {
                            this.inFlight = false;
                        }
                    }
                }
                entry.outcome = outcome;
                this.counts[outcome]++;
            }
            if (!this.stopping) {
                this.offset = end;
                this.status = end === this.entries.length ? 'done' : 'ready';
            }
        });
    }
}
