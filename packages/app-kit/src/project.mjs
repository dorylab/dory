import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectConfigSchema, projectManifestSchema, resolveProjectManifest } from '@getdory/app-protocol';
import { checkFrontend, resolveToolchain } from './backend.mjs';
import { generatedFiles, publishGenerated } from './generate.mjs';
import { checkTarget } from './typescript.mjs';
import { issue } from './i18n.mjs';

// The archive format still requires ui.entry, even when every view runs in Dory.
export const explorerEntry = '<!doctype html><meta charset="utf-8"><title>Dory Explorer</title>';

export async function readProject(root) {
    const read = async name => JSON.parse(await readFile(join(root, name), 'utf8'));
    let source;
    try {
        source = await read('dory.manifest.json');
    } catch (error) {
        throw issue(error.code === 'ENOENT' ? 'MANIFEST_MISSING' : 'INVALID_MANIFEST', undefined, error);
    }
    if (source?.schemaVersion !== 2) throw issue('INVALID_MANIFEST', undefined, projectManifestSchema.safeParse(source).error);
    const raw = await read('dory.config.json').catch(error => {
        throw issue('INVALID_PROJECT', undefined, error);
    });
    const toolchain = raw?.backend ? resolveToolchain(raw.backend.language) : undefined;
    const result = projectConfigSchema.safeParse(raw);
    if (!result.success || Boolean(source.backend) !== Boolean(toolchain)) throw issue('INVALID_PROJECT', undefined, result.error);
    const manifest = resolveProjectManifest(source, toolchain?.artifact);
    if (!result.data.frontend && (toolchain || manifest.type !== 'datasource' || manifest.ui.entry !== '/' || manifest.workspace.views.some(view => !('builtin' in view)))) {
        throw issue('INVALID_PROJECT');
    }
    return { root, manifest, config: result.data, toolchain };
}

export async function generateProject(project) {
    const contract = await project.toolchain?.generateContract(project);
    const files = generatedFiles(contract);
    await publishGenerated(project.root, files);
    return Object.keys(files);
}

export async function checkProject(root, manifest, backend) {
    const project = await readProject(root);
    if (Boolean(backend) !== Boolean(project.toolchain)) throw issue('INVALID_PROJECT');
    const files = generatedFiles(backend?.contract);
    const targets = [];
    if (project.config.frontend) {
        await checkFrontend(root);
        targets.push('frontend', 'tsconfig.tooling.json', 'tests/frontend');
    }
    targets.push('tests/tsconfig.json');
    if (manifest.type === 'datasource') targets.push('driver');
    const errors = (await project.toolchain?.check(project, files)) ?? [];
    if (errors.length) throw issue('TYPECHECK_FAILED', errors.map(e => e.message).join('\n'));
    for (const target of targets) checkTarget(root, target, files['backend.d.ts']);
    await publishGenerated(root, files);
    return project;
}
