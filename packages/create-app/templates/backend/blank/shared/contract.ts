import { defineContract, procedure } from '@getdory/app-backend/contract';
import { z } from 'zod';

export const contract = defineContract({
    greet: procedure({ input: z.object({ greeting: z.string().max(80) }), output: z.string() }),
});
