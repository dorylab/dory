import { receive } from '@dory/app-host/runtime/child';
import type { DriverRequest } from '@getdory/app-protocol';

const port = process.parentPort;
port.on('message', ({ data }: { data: DriverRequest }) => void receive(data, reply => port.postMessage(reply)));
