import { defineContract, procedure } from '@getdory/app-backend/contract';
import { z } from 'zod';

const input = z.object({
    viewId: z.string().uuid(),
    from: z.number(),
    to: z.number(),
    keyword: z.string().max(2048).optional(),
    level: z.string().optional(),
});

export const contract = defineContract({
    countEvents: procedure({ input, output: z.array(z.number()).length(48) }),
    summarizeEvents: procedure({ input, chunk: z.string(), output: z.number() }),
});
