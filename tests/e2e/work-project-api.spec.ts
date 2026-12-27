import { expect, test } from '@playwright/test';

test('personal Work projects persist a multi-base scope, reject stale and out-of-scope requests, and leave conversations intact', async ({ request }) => {
    test.setTimeout(120_000);
    const catalog = async () => {
        const response = await request.get('/api/data-agent');
        expect(response.ok()).toBe(true);
        return response.json();
    };
    const initial = await catalog();
    const connectionId = initial.connections[0].id;
    const name = 'Work project ' + crypto.randomUUID();
    const knowledgeModelIds: string[] = [];
    let projectId: string | undefined;
    let chatId: string | undefined;
    const projects = '/api/work-projects';
    try {
        for (const suffix of ['A', 'B']) {
            const response = await request.post('/api/actions/execute', { data: { actionId: 'knowledge.create', input: { name: name + suffix, connectionIds: [connectionId] } } });
            const model = await response.json();
            expect(model.ok, model.message).toBe(true);
            knowledgeModelIds.push(model.data.id);
        }
        const draft = { name, instructions: 'Use UTC for reporting', connectionIds: [connectionId], knowledgeModelIds };
        expect((await request.post(projects, { data: { ...draft, connectionIds: [], knowledgeModelIds: [] } })).status()).toBe(400);
        const created = await request.post(projects, { data: draft });
        expect(created.status(), await created.text()).toBe(201);
        const { project } = await created.json();
        projectId = project.id;
        expect(project).toMatchObject({ ...draft, revision: 1 });
        const url = projects + '/' + projectId;
        expect((await (await request.get(url)).json()).project).toEqual(project);
        const session = await request.post('/api/chat/sessions', { data: { type: 'global', connectionId } });
        expect(session.status()).toBe(201);
        chatId = (await session.json()).data.session.id;
        const move = await request.patch('/api/chat/session/' + chatId, { data: { projectId } });
        expect(move.status(), await move.text()).toBe(200);
        const grouped = await catalog();
        expect(grouped.sessions).toContainEqual(expect.objectContaining({ id: chatId, projectId }));
        expect(grouped.works).toContainEqual(expect.objectContaining({ id: chatId, projectId }));
        const pin = (kind: 'work' | 'project', pinned: boolean) => request.patch('/api/data-agent/pin', { data: { kind, id: kind === 'work' ? chatId : projectId, pinned } });
        expect((await request.patch('/api/data-agent/pin', { data: { kind: 'work', id: chatId, pinned: 'false' } })).status()).toBe(400);
        for (const pinned of [true, false]) {
            expect((await pin('project', pinned)).ok()).toBe(true);
            expect((await pin('work', pinned)).ok()).toBe(true);
            const next = await catalog();
            const pinnedAt = pinned ? expect.any(String) : null;
            expect(next.projects).toContainEqual(expect.objectContaining({ id: projectId, pinnedAt, revision: 1, updatedAt: project.updatedAt }));
            expect(next.works).toContainEqual(expect.objectContaining({ id: chatId, projectId, pinnedAt }));
        }
        const changed = { ...draft, connectionIds: [], revision: 1 };
        expect((await request.patch(url, { data: changed })).status()).toBe(200);
        expect((await request.patch(url, { data: changed })).status()).toBe(409);
        const references = await request.post(url + '/references', { data: { chatId, scope: { connectionIds: [] } } });
        expect(await references.json()).toEqual({ options: [] });
        const send = (fields: Record<string, unknown>) =>
            request.post('/api/chat', {
                data: {
                    chatId,
                    messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Test' }] }],
                    workModelConfigId: 'unavailable-' + chatId,
                    ...fields,
                },
            });
        // The real chat endpoint must reject these before resolving any model, including when projectId is omitted.
        expect((await send({ projectId: null })).status()).toBe(409);
        expect((await send({ projectRevision: 1 })).status()).toBe(409);
        expect((await send({ analysisScope: { connectionIds: [connectionId], connectionMode: 'manual' } })).status()).toBe(403);
        expect((await send({ analysisScope: { connectionIds: [], knowledgeMode: 'manual', knowledgeModelId: 'other' } })).status()).toBe(403);
        const valid = await send({});
        expect(await valid.json()).toEqual({ error: 'WORK_MODEL_UNAVAILABLE' });
        expect((await request.delete(url)).ok()).toBe(true);
        projectId = undefined;
        expect((await request.get(url)).status()).toBe(404);
        expect((await catalog()).sessions).toContainEqual(expect.objectContaining({ id: chatId, projectId: null }));
    } finally {
        if (projectId) await request.delete(projects + '/' + projectId);
        if (chatId) await request.delete('/api/chat/session/' + chatId);
        for (const knowledgeModelId of knowledgeModelIds) {
            await request.post('/api/actions/execute', { data: { actionId: 'knowledge.delete', input: { knowledgeModelId }, confirmationToken: 'knowledge.delete' } });
        }
    }
});
