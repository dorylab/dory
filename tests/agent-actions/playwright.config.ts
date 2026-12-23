import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:3471';
export default defineConfig({
    testDir: '.',
    workers: 1,
    timeout: 180_000,
    expect: { timeout: 30_000 },
    use: { baseURL, locale: 'en-US', screenshot: 'only-on-failure' },
    webServer: {
        cwd: resolve('apps/web'),
        command: 'yarn tsx ./scripts/dev-bootstrap.ts && yarn next dev --turbopack --hostname 127.0.0.1 --port 3471',
        url: baseURL + '/sign-in',
        timeout: 180_000,
        env: {
            DB_TYPE: 'pglite',
            PGLITE_DB_PATH: resolve('apps/web/.tmp/playwright/agent-actions-db'),
            DORY_LOCAL_FILES_STORAGE_DIR: resolve('apps/web/.tmp/playwright/agent-actions-files'),
            DORY_NEXT_DIST_DIR: '.tmp/playwright/agent-actions-next',
            DORY_RUNTIME: 'web',
            NEXT_PUBLIC_DORY_RUNTIME: 'web',
            NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION: 'false',
            NEXT_PUBLIC_DORY_CLOUD_API_URL: '',
            DORY_CLOUD_API_URL: '',
            BETTER_AUTH_URL: baseURL,
            BETTER_AUTH_SECRET: 'test-work-agent-auth-local-fixture-0123456789abcdef',
            DS_SECRET_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
            DORY_AI_PROVIDER: 'openai-compatible',
            DORY_AI_URL: 'http://127.0.0.1:3472/v1',
            DORY_AI_MODEL: 'fixture',
            DORY_AI_API_KEY: 'test-fixture',
            NEXT_PUBLIC_POSTHOG_KEY: '',
            DORY_INIT_USER_EMAIL: '',
        },
    },
});
