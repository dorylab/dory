import { expect } from '@playwright/test';
import { test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';
import type { KnowledgeProposal, ProposalResponse } from '@dory/shared/types/knowledge-proposal';

test('a private correction needs a target and a fresh preview, including after a concurrent edit', async ({ page }) => {
    test.setTimeout(120000);
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const proposal: KnowledgeProposal = {
        id: 'suggestion',
        status: 'pending',
        connectionId: 'conn-1',
        connectionName: 'GitHub',
        canIncludeSql: true,
        canCreate: false,
        targets: [
            { id: 'one', name: 'Engineering' },
            { id: 'two', name: 'Metrics' },
        ],
        payload: {
            kind: 'metric',
            itemIndex: 0,
            title: 'PR authors',
            definition: 'Count each author once.',
            conditions: 'Per repository',
            exceptions: '',
            basis: 'Removed day from the grouping.',
            inferred: true,
            fields: ['repo', 'author_id'],
        },
    };
    const session = {
        id: 'saved',
        title: 'PRs',
        type: 'global',
        connectionId: null,
        scope: { connectionMode: 'manual', connectionIds: ['conn-1'], knowledgeMode: 'auto' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    await page.route('**/api/data-agent', route =>
        route.fulfill({ json: { connections: [{ id: 'conn-1', name: 'GitHub', type: 'postgres', defaultDatabase: 'main' }], models: [], sessions: [session] } }),
    );
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/session/*', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    session,
                    messages: [
                        { id: 'question', role: 'user', metadata: { sqlHandoffId: 'evidence' }, parts: [{ type: 'text', text: 'Continue with this version' }] },
                        { id: 'answer', role: 'assistant', metadata: { userMessageId: 'question' }, parts: [{ type: 'text', text: 'Results updated.' }] },
                    ],
                },
            },
        }),
    );
    let confirms = 0,
        previews = 0;
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        const respond = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        if (actionId === 'work.listSqlHandoffHistory') return respond([{ messageId: 'question', available: false }]);
        if (actionId === 'knowledge.listVersions')
            return respond({ current: 4, canRestore: true, versions: [3, 4].map(revision => ({ revision, origin: 'proposal', createdAt: '2026-12-01T00:00:00Z' })) });
        if (actionId === 'knowledge.getVersion') return respond({ revision: input.revision, fileName: 'Existing.md', contentText: 'Saved edition ' + input.revision });
        if (actionId === 'knowledge.getProposal') {
            expect(input).toEqual({ handoffId: 'evidence', messageId: 'question', chatId: 'saved' });
            return respond({ status: 'ready', canWrite: true, proposals: [proposal] } satisfies ProposalResponse);
        }
        if (actionId === 'knowledge.previewProposal') {
            expect(input.knowledgeModelId).toBe('two');
            return respond({
                token: 'review-' + ++previews,
                expectedRevision: input.sourceId ? confirms + 1 : null,
                previousText: input.sourceId ? 'Daily count.' : null,
                candidates: [{ id: 'existing', revision: 1, fileName: 'Existing.md', relation: 'conflict', excerpt: 'Daily count.', editable: true }],
                sql: input.includeSql ? 'SELECT distinct author_id FROM pr_opened' : null,
                duplicateId: null,
            });
        }
        if (actionId === 'knowledge.confirmProposal') {
            expect(input.contentText).toContain('Only PR authors');
            expect(input.token).toBe('review-' + previews);
            expect(input.expectedRevision).toBe(confirms + 1);
            expect(input.includeSql).toBe(true);
            expect(input.sourceId).toBe('existing');
            if (++confirms === 1) return route.fulfill({ status: 409, json: { ok: false, message: 'Updated' } });
            proposal.status = 'saved';
            proposal.receipt = { knowledgeModelId: 'two', sourceId: 'existing', revision: 3 };
            return respond(proposal.receipt);
        }
        return route.fallback();
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + organization + '/work?chat=saved');
    await page.getByTestId('knowledge-proposal').getByRole('button', { name: 'Review knowledge suggestion' }).click();
    const dialog = page.getByRole('dialog');
    const preview = dialog.getByRole('button', { name: 'Preview changes' });
    await expect(preview).toBeDisabled();
    await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Metrics' }).click();
    await preview.click();
    await dialog.getByRole('button', { name: 'Review update' }).click();
    await expect(dialog.getByLabel('Document name (.md)')).toHaveValue('Existing.md');
    const body = dialog.getByLabel('Business definition and scope');
    await body.fill('Only PR authors, once per repository.');
    await dialog.getByRole('checkbox').click();
    await preview.click();
    await expect(dialog.getByText('SELECT distinct author_id FROM pr_opened')).toBeVisible();
    expect(confirms).toBe(0);
    const commit = dialog.getByRole('button', { name: 'Confirm update' });
    await commit.click();
    await expect(dialog.getByRole('alert')).toContainText('The document changed');
    await expect(body).toHaveValue('Only PR authors, once per repository.');
    await preview.click();
    await commit.click();
    await expect(page.getByRole('link', { name: /Saved PR authors/ })).toHaveAttribute('href', /sourceVersion=3/);
    const url = page.url();
    await page.getByRole('link', { name: /Saved PR authors/ }).click();
    await expect(dialog).toContainText('Saved edition 3');
    await expect(page).toHaveURL(url);
    await expect(dialog.getByRole('link', { name: /v3/ })).toHaveAttribute('href', /sourceVersion=3/);
    await expect(dialog.getByRole('button', { name: /Review restoration/ })).toHaveCount(0);
    expect(confirms).toBe(2);
});
