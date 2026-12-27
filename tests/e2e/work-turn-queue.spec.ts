import { expect, test } from '@playwright/test';

test('a persisted Work queue rejects stale tabs, wrong organizations and additional write credentials', async ({ request }) => {
    const catalog = await (await request.get('/api/data-agent')).json();
    const organizationId = (await (await request.get('/api/organization/access')).json()).data.access.organizationId;
    const session = await request.post('/api/chat/sessions', { data: { type: 'global', connectionId: catalog.connections[0].id } });
    expect(session.status()).toBe(201);
    const sessionId = (await session.json()).data.session.id;
    function queue(save?: unknown, org = organizationId) {
        return request.post('/api/chat/turns/queue', { headers: { 'x-dory-organization-id': org }, data: { sessionId, save } });
    }
    try {
        const draft = { id: crypto.randomUUID(), text: 'Only Hangzhou' };
        expect(await (await queue()).json()).toEqual({ revision: 0, drafts: [] });
        expect((await queue({ revision: 0, drafts: [{ ...draft, writeChoice: { mode: 'full' } }] })).status()).toBe(400);
        expect((await queue(undefined, 'wrong-organization')).status()).toBe(403);
        expect(await (await queue({ revision: 0, drafts: [draft] })).json()).toEqual({ revision: 1, drafts: [draft] });
        const edits = await Promise.all(['A', 'B'].map(text => queue({ revision: 1, drafts: [{ ...draft, text }] })));
        expect(edits.map(response => response.status()).sort()).toEqual([200, 409]);
        const saved = await (await queue()).json();
        expect(saved).toMatchObject({ revision: 2, drafts: [{ id: draft.id, text: edits[0].ok() ? 'A' : 'B' }] });
        expect(await (await queue({ revision: 2, drafts: [] })).json()).toEqual({ revision: 3, drafts: [] });
    } finally {
        await request.delete('/api/chat/session/' + sessionId);
    }
});
