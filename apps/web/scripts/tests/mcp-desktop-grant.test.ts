import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

// Desktop runtime is resolved when the module loads. This file runs in its own Node test process.
process.env.DORY_RUNTIME = 'desktop';
process.env.DS_SECRET_KEY = 'test-only-grant';
const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

const { issueMcpDesktopGrant, MCP_DESKTOP_GRANT_HEADER } = await import('@/lib/server/mcp/auth');
const { POST: dispatch } = await import('@/app/api/mcp/route');
const { POST: refresh } = await import('@/app/api/mcp/desktop-grant/refresh/route');

test('desktop MCP routes reject removed or altered Work headers and cannot refresh a turn into a standalone grant', async () => {
    const agentTurn = { workId: 'work-1', requestId: 'turn-1' };
    const { grant } = issueMcpDesktopGrant({ userId: 'user', organizationId: 'org', agentTurn });
    const work = 'x-dory-agent-work-id';
    const turn = 'x-dory-agent-request-id';
    const bound = { [work]: agentTurn.workId, [turn]: agentTurn.requestId };
    const request = (headers: Record<string, string>, path = '/api/mcp') =>
        new Request('http://localhost' + path, {
            method: 'POST',
            headers: { [MCP_DESKTOP_GRANT_HEADER]: grant, ...headers },
            body: JSON.stringify({ id: 'request', method: 'tools/list', jsonrpc: '2.0' }),
        });
    const altered: Record<string, string>[] = [{}, { [work]: agentTurn.workId }, { [turn]: agentTurn.requestId }, { ...bound, [work]: 'other' }, { ...bound, [turn]: 'other' }];
    for (const headers of altered) {
        const response = await dispatch(request(headers));
        assert.equal(response.status, 403);
        assert.match(await response.text(), /original Work turn/);
    }
    assert.equal((await dispatch(request({ ...bound, Authorization: 'Bearer dory_mcp_other' }))).status, 401);
    for (const headers of [{}, bound] as const) {
        const response = await refresh(request(headers, '/api/mcp/desktop-grant/refresh'));
        assert.equal(response.status, 403);
        assert.match(await response.text(), /cannot be refreshed/);
    }
});
