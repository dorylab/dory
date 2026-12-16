import { defineBackend } from '@getdory/app-backend';
import { contract } from '../../shared/contract';

export default defineBackend(contract, {
    async searchNotes(ctx, { keyword, category }) {
        const { rows, hasMore } = await ctx.data.scan({ table: 'notes', offset: 0, limit: 200 });
        // Keep this sample bounded. Larger projects can page via nextOffset.
        if (hasMore) throw Error('SAMPLE_TOO_LARGE');
        const pinned = await ctx.driver.invoke<number>('countPinned', {});
        const favorites = (await ctx.kv.get<number[]>('favorites')) ?? [];
        const notes = rows
            .map((row) => ({
                id: Number(row.id),
                title: String(row.title),
                owner: String(row.owner),
                pinned: Boolean(row.pinned),
            }))
            .filter((note) => {
                if (category === 'pinned' && !note.pinned) return false;
                if (category === 'favorites' && !favorites.includes(note.id)) return false;
                return note.title.toLowerCase().includes(keyword.trim().toLowerCase());
            });
        return { notes, pinned, favorites, total: rows.length };
    },
    async favorite(ctx, { id, enabled }) {
        const ids = new Set((await ctx.kv.get<number[]>('favorites')) ?? []);
        if (enabled) ids.add(id);
        else ids.delete(id);
        const favorites = [...ids];
        await ctx.kv.set('favorites', favorites);
        return favorites;
    },
});
