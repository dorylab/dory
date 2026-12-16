import { defineBackend } from '@getdory/app-backend';
import { contract } from '../../shared/contract';

export default defineBackend(contract, {
    async tables(ctx) {
        return (await ctx.catalog.listTables()).sort();
    },
});
