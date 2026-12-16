import type { DesktopDevBridge as Development, Manifest } from '@getdory/app-protocol';
import { approveOrigin, serviceJson, serviceOrigin, serviceStream, testServiceOrigin } from '@dory/app-host/backend-http';

type Setup = { origin: string; secret?: string; privateNetwork: boolean; allowExport: true };
export interface DesktopDevBridge extends Development {
    // Private to the host Inspector. No part of this bridge is exposed to a project.
    developmentService(sessionId: string, alias: string, change?: Setup | null): Promise<string | null>;
}

// One instance belongs to one open development page. There is deliberately no
// read or write path to an installed app's service registry or production keys.
export class DevelopmentServices {
    private readonly targets = new Map<string, { origin: string; secret?: string; privateAddresses: string[] }>();
    constructor(private readonly manifest: Manifest) {}
    async configure(alias: string, change: Setup | null | undefined, check: () => void, revoke: () => void) {
        check();
        const services = this.manifest.backend?.services;
        if (!services || typeof alias !== 'string' || !Object.prototype.hasOwnProperty.call(services, alias)) throw Error('FORBIDDEN');
        if (change === undefined) return this.targets.get(alias)?.origin ?? null;
        if (change === null) {
            revoke();
            this.targets.delete(alias);
            return null;
        }
        if (change.allowExport !== true || typeof change.privateNetwork !== 'boolean' || typeof change.origin !== 'string' || change.origin.length > 512) throw Error('FORBIDDEN');
        const origin = serviceOrigin(change.origin);
        const secret = change.secret;
        if (services[alias].authentication === 'bearer' ? typeof secret !== 'string' || !/^\S{1,8192}$/.test(secret) : secret !== undefined) throw Error('INVALID_REQUEST');
        const signal = AbortSignal.timeout(12000);
        const privateAddresses = await approveOrigin(origin, change.privateNetwork, signal);
        await testServiceOrigin(origin, privateAddresses, signal);
        check();
        revoke();
        this.targets.set(alias, { origin, secret, privateAddresses });
        return origin;
    }
    get connected() {
        return this.targets.size > 0;
    }
    async request(method: string, args: unknown[], signal: AbortSignal, check: () => Promise<void>, fixture: () => unknown) {
        const [alias, name, options] = args;
        if (typeof alias !== 'string' || typeof name !== 'string') throw Error('INVALID_REQUEST');
        const target = this.targets.get(alias);
        if (!target) return fixture();
        const operations = this.manifest.backend?.services?.[alias]?.operations;
        if (!operations || !Object.prototype.hasOwnProperty.call(operations, name)) throw Error('FORBIDDEN');
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'body')))
            throw Error('INVALID_REQUEST');
        const input = {
            ...target,
            operation: operations[name],
            body: options && typeof options === 'object' && 'body' in options ? options.body : undefined,
            signal,
            check: async () => {
                await check();
                if (this.targets.get(alias) !== target) throw Error('FORBIDDEN');
            },
        };
        if (method === 'http.stream' && input.operation.stream) return serviceStream(input);
        if (method === 'http.request') return serviceJson(input);
        throw Error('INVALID_REQUEST');
    }
}
