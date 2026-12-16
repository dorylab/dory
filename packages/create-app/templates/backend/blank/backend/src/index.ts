import { defineBackend } from '@getdory/app-backend';
import { contract } from '../../shared/contract';

export default defineBackend(contract, {
    async greet(ctx, { greeting }) {
        return [greeting, ctx.connection.name].join(' · ');
    },
});
