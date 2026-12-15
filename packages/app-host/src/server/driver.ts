import { receive } from '../runtime/child.js';
import type { DriverRequest } from '@dory/app-protocol';

process.once('disconnect', () => process.exit());
process.on('message', (request: DriverRequest) => void receive(request, reply => process.send?.(reply)));
