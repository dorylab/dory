import assert from 'node:assert/strict';
import test from 'node:test';

import { compileSystemPrompt } from '@/lib/ai/model/compile-system';
import { getProviderModelPresets } from '@/lib/ai/model/presets';

test('Work text output allows analysis explanations while task-specific title rules remain explicit', () => {
    const presets = getProviderModelPresets('qwen');
    const chat = compileSystemPrompt(presets.chat.system);
    assert.match(chat!, /include explanations appropriate to the task/);
    assert.doesNotMatch(chat!, /no explanations/i);
    const title = compileSystemPrompt(presets.title.system, 'es');
    assert.match(title!, /Responde en español/);
    assert.doesNotMatch(title!, /user's language/);
    assert.match(compileSystemPrompt(presets.title.system)!, /Return a concise title only/);
});

test('structured output keeps strict JSON constraints', () => {
    assert.match(compileSystemPrompt({ output: { kind: 'json', strict: true } })!, /JSON string only/);
    assert.match(compileSystemPrompt({ output: { kind: 'json', strict: true } })!, /strict JSON parseable/);
});
