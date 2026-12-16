import { createGateway } from './gateway/index.mjs';
import { quickjs } from './runtimes/quickjs/index.mjs';

export { maxBundle, maxContract } from './limits.mjs';
export { createArtifact, serializeArtifact, deserializeArtifact, contractDigest } from './contracts/artifact.mjs';
export { configureWorker } from './runtimes/quickjs/index.mjs';
export { evaluateGuest } from './runtimes/quickjs/vm.mjs';
export { createDevelopmentStore } from './capabilities/store.mjs';

export const { probeBackend, runBackend } = createGateway([quickjs]);
