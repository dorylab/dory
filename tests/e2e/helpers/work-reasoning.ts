import { expect, type Page } from '@playwright/test';

export async function exerciseWorkReasoning(page: Page) {
    const options = [
        { id: 'provider', modelId: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'provider', modelId: 'o3', label: 'O3', reasoningLevels: ['low', 'medium', 'high'] },
        { id: 'provider', modelId: 'gpt-4o', label: 'GPT-4o' },
    ];
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [] } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { userId: 'viewer', organizationId: 'test-org', defaultModelKey: JSON.stringify(['provider', 'gpt-6.3-astra']), aiModelOptions: options } }),
    );
    const workspace = new URL(page.url());
    await page.goto(new URL('/' + workspace.pathname.split('/')[1] + '/work', workspace).href);
    const picker = page.getByTestId('agent-composer').getByRole('button', { name: 'AI model' });
    await picker.click();
    const slider = page.getByRole('slider', { name: 'Reasoning effort' });
    await expect(slider).toHaveAttribute('max', '5');
    const panel = page.getByRole('dialog', { name: 'Reasoning effort' });
    await expect(panel.getByRole('button')).toHaveCount(2);
    await panel.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    const initialPosition = await panel.boundingBox();
    await slider.press('ArrowRight');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Low');
    await slider.press('ArrowRight');
    await expect(picker).toContainText('Medium');
    await expect.poll(() => panel.boundingBox()).toEqual(initialPosition);
    const box = await slider.boundingBox();
    if (!box) throw new Error('Missing reasoning thumb');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 155, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(slider).toHaveAttribute('aria-valuetext', 'Max');
    await expect.poll(() => panel.boundingBox()).toEqual(initialPosition);
    await panel.getByRole('button', { name: 'AI model' }).click();
    await page.getByRole('option', { name: 'O3', exact: true }).click();
    await expect(picker).toContainText('Default');
    await picker.click();
    await expect(slider).toHaveAttribute('max', '3');
    await panel.getByRole('button', { name: 'AI model' }).click();
    await page.getByRole('option', { name: 'GPT-4o', exact: true }).click();
    await expect(picker).toHaveText('GPT-4o');
    await picker.click();
    await expect(page.getByRole('dialog', { name: 'AI model' })).toBeVisible();
    await expect(slider).toHaveCount(0);
}
