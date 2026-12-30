import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:3217';
const userData = resolve(process.env.DORY_TEST_DESKTOP_PROFILE ?? 'apps/web/.tmp/playwright-desktop/profile');
const cloud = 'http://127.0.0.1:3218/api';

export default defineConfig({
    testDir: '.',
    workers: 1,
    timeout: 120_000,
    expect: { timeout: 20_000 },
    use: { baseURL, locale: 'en-US', screenshot: 'only-on-failure' },
    webServer: {
        cwd: resolve('apps/web'),
        command: 'yarn tsx ./scripts/dev-bootstrap.ts && yarn next dev --turbopack --hostname 127.0.0.1 --port 3217',
        url: baseURL + '/welcome',
        timeout: 180_000,
        reuseExistingServer: process.env.PLAYWRIGHT_REUSE_DESKTOP === '1',
        env: {
            DORY_RUNTIME: 'desktop',
            NEXT_PUBLIC_DORY_RUNTIME: 'desktop',
            DORY_NEXT_DIST_DIR: '.next-e2e-final',
            DORY_DESKTOP_USER_DATA_PATH: userData,
            DB_TYPE: 'pglite',
            PGLITE_DB_PATH: resolve(userData, 'db'),
            DORY_CLOUD_API_URL: cloud,
            NEXT_PUBLIC_DORY_CLOUD_API_URL: cloud,
            BETTER_AUTH_URL: baseURL,
            DORY_ELECTRON_ORIGIN: baseURL,
            BETTER_AUTH_API_KEY: '',
            NEXT_PUBLIC_POSTHOG_KEY: '',
            DORY_INIT_USER_EMAIL: '',
            BETTER_AUTH_SECRET: 'desktop-end-to-end-tests-only-0123456789abcdef',
            DS_SECRET_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        },
    },
});
