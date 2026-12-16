import { defineContract, procedure } from '@getdory/app-backend/contract';
import { z } from 'zod';

const note = z.object({ id: z.number(), title: z.string(), owner: z.string(), pinned: z.boolean() });

export const contract = defineContract({
    searchNotes: procedure({
        input: z.object({ keyword: z.string().max(512), category: z.enum(['all', 'pinned', 'favorites']) }),
        output: z.object({ notes: z.array(note), favorites: z.array(z.number()), pinned: z.number(), total: z.number() }),
    }),
    favorite: procedure({
        input: z.object({ id: z.number(), enabled: z.boolean() }),
        output: z.array(z.number()),
    }),
});
