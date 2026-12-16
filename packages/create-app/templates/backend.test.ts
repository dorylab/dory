import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateContract } from '@getdory/app-backend/contract';
import { manifestSchema, parseBackendContract } from '@getdory/app-protocol';
import { contract } from '../shared/contract.ts';
import definition from '../dory.manifest.json' with { type: 'json' };

test('backend contract matches the declared methods', () => {
    const { backend } = manifestSchema.parse(definition);
    assert.ok(backend);
    assert.deepEqual(parseBackendContract(backend, generateContract(contract)), generateContract(contract));
});
