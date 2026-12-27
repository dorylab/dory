import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const serverOnly = require.resolve('server-only');
require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;
const { buildDoryChatAgent } = await import('@/lib/ai/agents/chat-agent');

for (const name of ['sqlRunner', 'workWrite', 'createWorkReport', 'unclassified']) {
    test('Work checks for a redirect only between completed read steps, first tool ' + name, async () => {
        const prompts: string[] = [];
        const executed: string[] = [];
        const checkpoints: string[][] = [];
        const model = new MockLanguageModelV4({
            doGenerate: async options => {
                prompts.push(JSON.stringify(options.prompt));
                const call = [name, 'readArtifact'][prompts.length - 1];
                return {
                    content: call
                        ? [{ type: 'tool-call' as const, toolName: call, toolCallId: 'call-' + prompts.length, input: '{}' }]
                        : [{ type: 'text' as const, text: 'Analysis complete.' }],
                    finishReason: { unified: call ? ('tool-calls' as const) : ('stop' as const), raw: call ? 'tool_calls' : 'stop' },
                    usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } },
                    warnings: [],
                };
            },
        });
        const step = (id: string) =>
            tool({
                inputSchema: z.object({}),
                execute: async () => {
                    await Promise.resolve();
                    executed.push(id);
                    return { ok: true, value: 'Recorded ' + id };
                },
            });
        const agent = buildDoryChatAgent({
            model,
            tools: { [name]: step(name), readArtifact: step('readArtifact') },
            instructions: 'Compare sales by city.',
            context: {},
            requestId: 'scope-check',
            recordUsage: async () => {},
            steer: async () => {
                checkpoints.push([...executed]);
                return 'Only Hangzhou';
            },
        });
        await agent.generate({ prompt: 'All cities' });
        assert.deepEqual(executed, [name, 'readArtifact']);
        const safe = name === 'sqlRunner';
        assert.deepEqual(checkpoints, safe ? [[name]] : []);
        assert.deepEqual(
            prompts.map(prompt => (prompt.match(/Only Hangzhou/g) ?? []).length),
            safe ? [0, 1, 1] : [0, 0, 0],
        );
        assert.ok(prompts[1].includes('Recorded ' + name));
        assert.ok(prompts[2].includes('Recorded readArtifact'));
    });
}
