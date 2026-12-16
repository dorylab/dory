import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { expect, test } from '@playwright/test';

test('preview serves the App in a sandboxed frame', async ({ page }) => {
    const preview = spawn('dory-app', ['preview', '--locale', 'en', '--json'], {
        stdio: ['ignore', 'pipe', 'inherit'],
        signal: AbortSignal.timeout(85_000),
    });
    try {
        for await (const line of createInterface({ input: preview.stdout })) {
            const event = JSON.parse(line);
            if (event.event === 'error') throw Error(event.error.code);
            if (event.event !== 'ready') continue;
            await page.goto(event.data.url);
            await expect(page.frameLocator('iframe[sandbox]').getByRole('heading', { level: 1 })).toBeVisible();
            return;
        }
        throw Error('Preview stopped before ready');
    } finally {
        preview.kill('SIGTERM');
    }
});
