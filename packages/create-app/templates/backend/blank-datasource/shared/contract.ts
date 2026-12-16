import { defineContract, procedure } from '@getdory/app-backend/contract';
import { z } from 'zod';

export const contract = defineContract({
    tables: procedure({ input: z.object({}), output: z.array(z.string()) }),
});
