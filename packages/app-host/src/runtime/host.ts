import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    DRIVER_PROTOCOL_VERSION,
    REMOTE_SQL_TIMEOUT_MS,
    featureSet,
    sqlMethodAccess,
    type DriverMethod,
    type DriverRequest,
    type DriverResponse,
    type Features,
    type DataSourceAppManifest,
} from '@getdory/app-protocol';

import { checkSize, errorCode } from './wire.js';

type InFlight = {
    sessionId: string;
    finish: (error?: string, result?: unknown) => void;
};

export interface DriverProcess {
    readonly pid?: number;
    once(event: 'spawn' | 'exit' | 'error', callback: () => void): unknown;
    on(event: 'message', callback: (reply: DriverResponse) => void): unknown;
    postMessage(request: DriverRequest): void;
    kill(): void;
}

export type LaunchDriver = (root: string, entry: string) => DriverProcess;

function fork(root: string, entry: string, launch: LaunchDriver) {
    try {
        const base = realpathSync(root);
        const target = resolve(base, entry);
        if (realpathSync(target) !== target) throw new Error();
        return launch(base, target);
    } catch {
        throw new Error('DRIVER_UNAVAILABLE');
    }
}

export class DriverHost {
    readonly ready: Promise<Features>;
    private readonly child: DriverProcess;
    private readonly exited: Promise<void>;
    private readonly pending = new Map<string, InFlight>();
    private closed = false;

    constructor(
        root: string,
        driver: DataSourceAppManifest['driver'],
        launch: LaunchDriver,
        private readonly onExit: (reason: string) => void,
    ) {
        this.child = fork(root, driver.entry, launch);
        this.exited = new Promise(resolve =>
            this.child.once('exit', () => {
                this.end('DRIVER_CRASHED');
                resolve();
            }),
        );
        this.child.once('error', () => this.end('DRIVER_CRASHED'));
        this.child.on('message', (reply: DriverResponse) => {
            const target = this.pending.get(reply?.requestId);
            if (!target || reply.sessionId !== target.sessionId || reply.protocolVersion !== DRIVER_PROTOCOL_VERSION) return;
            try {
                checkSize(reply);
                if ('error' in reply) target.finish(errorCode(reply.error));
                else target.finish(undefined, reply.result);
            } catch (error) {
                target.finish(errorCode(error));
            }
        });
        this.ready = this.send('', 'hello', { capabilities: driver.capabilities, methods: driver.methods }).then(result => {
            const features = featureSet.safeParse(result);
            if (!features.success) throw new Error('DRIVER_INCOMPATIBLE');
            return features.data;
        });
    }

    send(sessionId: string, method: DriverMethod, params: Record<string, unknown> = {}, signal?: AbortSignal, context?: DriverRequest['context']): Promise<unknown> {
        return new Promise((resolve, reject) => {
            if (this.closed) throw new Error('DRIVER_STOPPED');
            if (signal?.aborted) throw new Error('CANCELLED');
            // External client IDs can be reused across connections and after cancellation.
            const requestId = randomUUID();
            const message: DriverRequest = { protocolVersion: DRIVER_PROTOCOL_VERSION, sessionId, requestId, method, params, ...(context && { context }) };
            checkSize(message);
            const access = method === 'invoke' ? sqlMethodAccess(params.method) : undefined;
            const query = method === 'executeSql' || !!access;
            const timer = query ? setTimeout(() => abort('QUERY_TIMEOUT'), REMOTE_SQL_TIMEOUT_MS) : setTimeout(() => this.end('DRIVER_TIMEOUT'), method === 'close' ? 3000 : 25000);
            const mayWrite = context?.workWrite || access === 'sql.write' || (method === 'executeSql' && params.readOnly === false);
            const finish = (error?: string, result?: unknown) => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', cancel);
                this.pending.delete(requestId);
                if (error)
                    reject(
                        new Error(
                            mayWrite && ['CANCELLED', 'DRIVER_CRASHED', 'DRIVER_TIMEOUT', 'QUERY_TIMEOUT', 'DRIVER_STOPPED', 'SESSION_CLOSED'].includes(error)
                                ? 'SQL_OUTCOME_UNKNOWN'
                                : error,
                        ),
                    );
                else resolve(result);
            };
            const cancel = () => abort('CANCELLED');
            const abort = (reason: 'CANCELLED' | 'QUERY_TIMEOUT') => {
                // A SQL timeout belongs to this request. Other sessions may be
                // executing in the same driver process under different grants.
                if (query) finish(reason);
                else reject(new Error(reason));
                try {
                    this.child.postMessage({ ...message, method: 'cancel', params: {} });
                } catch {
                    this.end('DRIVER_CRASHED');
                }
            };
            this.pending.set(requestId, { sessionId, finish });
            signal?.addEventListener('abort', cancel, { once: true });
            const post = () => {
                if (this.closed) {
                    this.child.kill();
                    return;
                }
                try {
                    this.child.postMessage(message);
                } catch {
                    finish('INVALID_REQUEST');
                }
            };
            if (method === 'hello') this.child.once('spawn', post);
            else post();
        });
    }

    private end(reason: string) {
        if (this.closed) return;
        this.closed = true;
        for (const request of this.pending.values()) request.finish(reason);
        this.onExit(reason);
        if (this.child.pid !== undefined) this.child.kill();
    }

    async stop() {
        this.end('DRIVER_STOPPED');
        await this.exited;
    }
}
