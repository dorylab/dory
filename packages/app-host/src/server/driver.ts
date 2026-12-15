import { receive } from '../runtime/child.js';
import type { DriverRequest } from '@getdory/app-protocol';

process.once('disconnect', () => process.exit());
process.on('message', (request: DriverRequest) => void receive(request, reply => process.send?.(reply)));
