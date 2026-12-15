import assert from 'node:assert/strict';
import { test } from 'node:test';
import { manifestSchema } from '@getdory/app-protocol';
import definition from '../dory.manifest.json' with { type: 'json' };

test('the default page is a local view', () => {
    const { workspace } = manifestSchema.parse(definition);
    const current = workspace.views.find(view => view.id === workspace.defaultView);
    assert.ok(current && 'path' in current);
});
