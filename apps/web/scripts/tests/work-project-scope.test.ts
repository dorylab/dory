import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { ChatMessageRecord } from '@dory/shared';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { isWorkScopeCompatible, resolveProjectSelection } from '@dory/shared/utils/work-project';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { projectHistory, projectKnowledgeAllowed } = await import('@/lib/server/work-project-context');

const project = {
    name: 'Sales',
    instructions: '',
    connectionIds: ['commerce', 'events'],
    databasesByConnection: { commerce: ['orders', 'accounts'] },
    knowledgeModelIds: ['sales', 'metrics'],
};
const scope = { ...resolveProjectSelection(project), projectId: 'project' };

test('project Auto expands only to project resources, manual can only narrow, legacy knowledge is supported', () => {
    assert.deepEqual(scope.connectionIds, project.connectionIds);
    assert.deepEqual(scope.knowledgeModelIds, project.knowledgeModelIds);
    assert.deepEqual(scope.databasesByConnection, project.databasesByConnection);
    const subset = resolveProjectSelection(project, { connectionIds: ['commerce'], knowledgeModelId: 'sales' });
    assert.deepEqual(subset.databasesByConnection, project.databasesByConnection);
    assert.deepEqual(subset.knowledgeModelIds, ['sales']);
    assert.equal(isWorkScopeCompatible(subset, scope), true);
    assert.equal(isWorkScopeCompatible(scope, subset), false);
    assert.throws(() => resolveProjectSelection(project, { connectionIds: ['unknown'] }), /outside/);
    assert.throws(() => resolveProjectSelection(project, { connectionIds: ['commerce'], databasesByConnection: { commerce: 'private' } }), /outside/);
    assert.throws(() => resolveProjectSelection(project, { connectionIds: [], knowledgeModelIds: ['third'] }), /outside/);
    assert.throws(() => resolveProjectSelection(project, { connectionIds: [], connectionMode: 'none', knowledgeMode: 'none' }), /at least one/);
    assert.equal(isWorkScopeCompatible({ ...scope, databasesByConnection: {} }, scope), false);
    assert.equal(isWorkScopeCompatible({ ...scope, knowledgeSourceIds: ['private'] }, { ...scope, knowledgeSourceIds: ['orders'] }), false);
});

test('an unconfigured axis stays disabled, including project Knowledge read by reference', () => {
    const knowledge = resolveProjectSelection({ ...project, connectionIds: [], databasesByConnection: {} });
    assert.equal(knowledge.connectionMode, 'none');
    assert.deepEqual(knowledge.connectionIds, []);
    assert.equal(resolveProjectSelection({ ...project, knowledgeModelIds: [] }).knowledgeMode, 'none');
    assert.equal(projectKnowledgeAllowed(scope, 'dory://knowledge/sales/sources/doc'), true);
    assert.equal(projectKnowledgeAllowed(scope, 'dory://knowledge/other/queries/query'), false);
    assert.equal(projectKnowledgeAllowed(scope, 'invalid'), false);
});

test('a project context boundary is permanent across compatible turns, restores and moves', () => {
    function message(id: string, role: 'user' | 'assistant', previous?: AnalysisScope): ChatMessageRecord {
        return {
            id,
            role,
            organizationId: 'org',
            sessionId: 'chat',
            sequence: id,
            userId: role === 'user' ? 'owner' : null,
            connectionId: null,
            createdAt: new Date(),
            parts: [{ type: 'text', text: id }],
            metadata: previous ? { projectContextId: previous.projectContextId, projectScope: role === 'user' ? previous : undefined } : null,
        };
    }
    const history = [message('1', 'user'), message('2', 'assistant')];
    assert.deepEqual(projectHistory(history, scope, 'a'), { messages: [], reset: true, contextId: 'a' });
    const first = { ...scope, projectContextId: 'a' };
    history.push(message('3', 'user', first), message('4', 'assistant', first));
    assert.deepEqual(
        projectHistory(history, scope, 'b').messages.map(item => item.id),
        ['3', '4'],
    );
    const narrow = { ...scope, knowledgeModelIds: ['metrics'] };
    assert.deepEqual(projectHistory(history, narrow, 'c'), { messages: [], reset: true, contextId: 'c' });
    history.push(message('5', 'user', { ...narrow, projectContextId: 'c' }));
    assert.deepEqual(
        projectHistory(history, scope, 'd').messages.map(item => item.id),
        ['5'],
    );
    assert.deepEqual(projectHistory(history, { ...scope, projectId: 'another' }, 'e'), { messages: [], reset: true, contextId: 'e' });
});
