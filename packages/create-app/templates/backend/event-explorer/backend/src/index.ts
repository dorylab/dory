import type { z } from 'zod';
import { defineBackend, type BackendContext } from '@getdory/app-backend';
import { contract } from '../../shared/contract';

async function counts(ctx: BackendContext, input: z.infer<typeof contract.countEvents.input>) {
    const { level, ...bounds } = input;
    const intervalMs = Math.ceil((bounds.to - bounds.from) / 48);
    const views = await ctx.views.list();
    const severity = views.find((view) => view.id === bounds.viewId)?.config.severity;
    if (level && !severity) throw Error('INVALID_VIEW');
    const { buckets } = await ctx.data.aggregate({
        ...bounds,
        kind: 'histogram',
        intervalMs,
        filters: severity && level ? [{ field: [severity], op: 'eq', value: level }] : [],
    });
    const bins = Array<number>(48).fill(0);
    for (const { time, count } of buckets) {
        const index = Math.floor((time - bounds.from) / intervalMs);
        bins[Math.max(0, Math.min(47, index))] += count;
    }
    return bins;
}

export default defineBackend(contract, {
    countEvents: counts,
    async *summarizeEvents(ctx, input) {
        const bins = await counts(ctx, input);
        await ctx.progress(0.5);
        // Send counts only. Browser previews use fixtures/services/model/generate.json.
        for await (const text of ctx.http.stream('model', 'generate', { body: { bins, locale: ctx.app.locale } })) {
            yield text;
        }
        await ctx.progress(1);
        return bins.reduce((sum, count) => sum + count, 0);
    },
});
