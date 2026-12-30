import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const key = z.string().min(1).max(512);
export const selection = z
    .strictObject({
        action: z.enum(['persist', 'expire', 'delete']),
        seconds: z.int().positive().max(2147483647).optional(),
        keys: z.array(key).min(1).max(100000).optional(),
        pattern: z.string().min(1).max(1024).optional(),
    })
    .refine(v => !!v.keys !== !!v.pattern && (v.action === 'expire') === (v.seconds !== undefined));
type Selection = z.infer<typeof selection>;
type Outcome = 'success' | 'unchanged' | 'skipped' | 'failed' | 'unknown';
type Entry = { key: string; version: string; outcome?: Outcome };
export type BatchIO = {
    read: (method: string, args: object) => Promise<unknown>;
    write: (method: 'update' | 'delete', params: object, stopped: () => boolean) => Promise<Outcome | null>;
    checkpoint: (summary: object) => Promise<void>;
};
export class RedisBatch {
    readonly id = randomUUID();
    readonly entries: Entry[] = [];
    readonly counts = { success: 0, unchanged: 0, skipped: 0, failed: 0, unknown: 0 };
    status: 'scanning' | 'ready' | 'running' | 'stopping' | 'stopped' | 'done' | 'failed' = 'scanning';
    offset = 0;
    complete = false;
    touched = Date.now();
    inFlight = false;
    constructor(
        readonly revision: string,
        readonly plan: Selection,
        readonly limit: number,
        readonly io: BatchIO,
    ) {}
    get active() {
        return ['scanning', 'running', 'ready', 'stopping'].includes(this.status);
    }
    get stopping() {
        return this.status === 'stopping';
    }
    get end() {
        return Math.min(this.entries.length, this.offset + this.limit);
    }
    summary() {
        return {
            id: this.id,
            status: this.status,
            action: this.plan.action,
            seconds: this.plan.seconds,
            total: this.entries.length,
            complete: this.complete,
            offset: this.offset,
            end: this.end,
            ...this.counts,
            inFlight: this.inFlight,
            remaining: this.entries.length - Object.values(this.counts).reduce((a, b) => a + b, 0),
        };
    }
    view(page: number) {
        const start = (this.status === 'ready' ? this.offset : 0) + page * 50;
        return {
            ...this.summary(),
            pattern: this.plan.pattern,
            items: this.entries
                .slice(start, Math.min(start + 50, this.status === 'ready' ? this.end : this.entries.length))
                .map(({ key, version, outcome }) => ({ key, outcome, warning: version.includes(':') ? undefined : version })),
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
    scan() {
        return this.run(async () => {
            const seen = new Set<string>();
            let cursor: string | null = null;
            do {
                if (this.stopping) return;
                const page: { keys: string[]; cursor: string | null } = this.plan.keys
                    ? { keys: this.plan.keys, cursor: null }
                    : z
                          .object({ keys: z.array(key), cursor: z.string().nullable(), skipped: z.literal(0) })
                          .parse(await this.io.read('redisPage', { pattern: this.plan.pattern, complete: true, cursor: cursor ?? '' }));
                cursor = page.cursor;
                const keys = page.keys.filter(k => !seen.has(k) && seen.add(k));
                if (seen.size > 100000) throw Error('RESULT_ROW_TOO_LARGE');
                for (let i = 0; i < keys.length; i += 20) {
                    if (this.stopping) return;
                    const chunk = keys.slice(i, i + 20);
                    const { versions } = z.object({ versions: z.array(z.string()).length(chunk.length) }).parse(await this.io.read('redisVersions', { keys: chunk }));
                    chunk.forEach((key, i) => this.entries.push({ key, version: versions[i] }));
                }
            } while (cursor);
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
        if (!this.complete || this.status !== 'ready' || offset !== this.offset) throw Error('INVALID_REQUEST');
        this.status = 'running';
        const end = this.end;
        const expiresAt = this.plan.action === 'persist' ? -1 : Date.now() + (this.plan.seconds ?? 0) * 1000;
        return this.run(async () => {
            for (const entry of this.entries.slice(offset, end)) {
                if (this.stopping) return;
                const { key: id, version } = entry;
                let outcome: Outcome = 'skipped';
                if (/^[a-f0-9]{40}:-?\d+(?::\d+)?$/.test(version)) {
                    const params = { id, table: 'keys', version };
                    this.inFlight = true;
                    await this.save();
                    if (this.stopping) {
                        this.inFlight = false;
                        return;
                    }
                    try {
                        const stopped = () => this.stopping;
                        const result =
                            this.plan.action === 'delete'
                                ? await this.io.write('delete', params, stopped)
                                : await this.io.write('update', { ...params, values: { op: 'expiry', expiresAt } }, stopped);
                        if (result === null) return;
                        outcome = result;
                    } catch (error) {
                        entry.outcome = 'unknown';
                        this.counts.unknown++;
                        throw error;
                    } finally {
                        this.inFlight = false;
                    }
                }
                entry.outcome = outcome;
                this.counts[outcome]++;
            }
            if (!this.stopping) this.offset = end;
            if (!this.stopping) this.status = end === this.entries.length ? 'done' : 'ready';
        });
    }
}
