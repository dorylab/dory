import assert from 'node:assert/strict';
import { test } from 'vitest';
import { resolveProjectManifest } from '@getdory/app-protocol';
import definition from '../../dory.manifest.json';

test('the default page is a local view', () => {
    const { workspace } = resolveProjectManifest(definition);
    const current = workspace.views.find((view) => view.id === workspace.defaultView);
    assert.ok(current && 'path' in current);
});
