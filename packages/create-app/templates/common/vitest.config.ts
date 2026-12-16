import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        projects: [
            { test: { name: 'node', environment: 'node', include: ['tests/{contracts,backend,driver}/**/*.test.ts'] } },
            {
                test: {
                    name: 'frontend',
                    server: { deps: { inline: ['@getdory/app-ui'] } },
                    environment: 'jsdom',
                    include: ['tests/frontend/**/*.test.tsx'],
                },
            },
        ],
    },
});
