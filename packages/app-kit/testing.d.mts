import type { Manifest } from '@getdory/app-protocol';
import type { BackendArtifact } from './dist/runtime.mjs';
export { resolveProjectManifest } from '@getdory/app-protocol';
export { createDevelopmentStore, runBackend, probeBackend, type BackendArtifact, type Options } from './dist/runtime.mjs';
export function compileBackend(root: string, manifest: Manifest, development?: boolean): Promise<BackendArtifact | undefined>;
