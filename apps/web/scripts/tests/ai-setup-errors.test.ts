import assert from 'node:assert/strict';
import test from 'node:test';
import { aiErrorMessage, isAiConsentError, isAiSetupError, isMissingAiEnvError } from '../../lib/ai/errors';

test('recognizes setup errors from chat, AI SDK, actions and self-hosted providers', () => {
    const body = JSON.stringify({ error: 'WORK_MODEL_UNAVAILABLE' });
    for (const failure of [
        body,
        new Error(body),
        { statusCode: 409, message: 'Conflict', responseBody: body },
        { error: { code: 'MISSING_AI_ENV', message: 'Setup required' } },
        { code: 'ACTION_EXECUTION_FAILED', message: 'WORK_MODEL_UNAVAILABLE' },
        new Error('DORY_AI_API_KEY is required'),
        new Error('DORY_AI_CF_GATEWAY is required (or set DORY_AI_URL with /v1/{account}/{gateway}/compat)'),
        'MISSING_AI_ENV',
    ]) {
        assert.equal(isAiSetupError(failure), true);
        assert.equal(aiErrorMessage(failure), '');
    }
    assert.equal(isMissingAiEnvError(body), false);
});

test('preserves useful errors and guest translations without displaying serialized payloads', () => {
    for (const failure of ['AI_GUEST_QUOTA_EXCEEDED', 'AI_GUEST_RATE_LIMITED', 'Failed to fetch', 'Copilot model unavailable', 'Invalid API key']) {
        assert.equal(isAiSetupError(failure), false);
        assert.equal(aiErrorMessage(new Error(JSON.stringify({ error: failure }))), failure);
    }
    assert.equal(aiErrorMessage({ code: 'AI_QUOTA_EXCEEDED', message: 'Monthly quota exceeded' }), 'Monthly quota exceeded');
    assert.equal(aiErrorMessage('{"code":"UNEXPECTED","data":{"secret":"redact"}}'), '');
    assert.equal(aiErrorMessage('{"error":'), '');
    assert.equal(aiErrorMessage('<!DOCTYPE html><html>Bad gateway</html>'), '');
    assert.equal(isAiSetupError({ request: { prompt: 'WORK_MODEL_UNAVAILABLE' } }), false);
    assert.equal(isAiSetupError('Your DORY_AI_API_KEY was rejected'), false);
});

test('cloud consent failures are distinct from configuration and quota errors', () => {
    const error = new Error(JSON.stringify({ error: 'AI_GUEST_CONSENT_REQUIRED' }));
    assert.equal(isAiConsentError(error), true);
    assert.equal(isAiSetupError(error), false);
    assert.equal(isAiConsentError('AI_GUEST_QUOTA_EXCEEDED'), false);
    assert.equal(isAiConsentError('WORK_MODEL_UNAVAILABLE'), false);
});
