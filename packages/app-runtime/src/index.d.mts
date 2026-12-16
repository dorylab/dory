import type { AppFeatures, BackendCall, BackendContract, BackendEvent, Manifest } from '@getdory/app-protocol';

export type ServiceMocks = Record<string, Record<string, { response?: unknown; chunks?: string[] }>>;
export interface BackendArtifact {
    readonly runtime: string;
    readonly abiVersion: number;
    readonly entry: string;
    readonly files: ReadonlyMap<string, Uint8Array>;
    readonly contract: BackendContract;
    readonly digest: string;
    readonly mocks?: ServiceMocks;
}
export type SerializedArtifact = Omit<BackendArtifact, 'files'> & { files: Record<string, string> };
export type Operation = (method: string, args: unknown[], signal: AbortSignal) => Promise<unknown>;
export type RuntimeEvent = { type: 'progress' | 'chunk' | 'result'; value: unknown } | { type: 'error'; code: string };
export interface RuntimeInvocation {
    artifact: BackendArtifact;
    metadata: {
        app: Pick<Manifest, 'id' | 'name' | 'version' | 'type'> & { locale: string };
        connection: Options['connection'];
    };
    call: BackendCall;
    timeout: number;
    measure?: (bytes: number) => void;
}
export interface CapabilityBroker {
    call(method: string, args: unknown[]): Promise<unknown>;
}
export interface BackendRuntime {
    readonly id: string;
    readonly abiVersion: number;
    probe(artifact: BackendArtifact, signal: AbortSignal): Promise<void>;
    execute(invocation: RuntimeInvocation, host: CapabilityBroker, signal: AbortSignal): AsyncIterable<RuntimeEvent>;
}
export interface Options {
    bundle: BackendArtifact;
    manifest: Manifest;
    call: BackendCall;
    features?: AppFeatures;
    scope?: string;
    connection: { id: string; name: string; driverId: string };
    signal?: AbortSignal;
    check?: () => Promise<void>;
    mock?: boolean;
    measure?: (bytes: number) => void;
    operation: Operation;
    onEvent?: (event: BackendEvent) => Promise<void>;
    log?: (method: string, args: unknown[]) => void;
    audit?: (event: { method: string; runtime: string; durationMs: number; bytes: number; outcome: string }) => void;
}
export const maxBundle: number;
export const maxContract: number;
export function createArtifact(manifest: Manifest, code: string | Uint8Array, contract: unknown, mocks?: ServiceMocks): BackendArtifact;
export function serializeArtifact(artifact: BackendArtifact): SerializedArtifact;
export function deserializeArtifact(manifest: Manifest, wire: unknown): BackendArtifact;
export function contractDigest(value: unknown): string;
export function configureWorker(spawn: () => unknown): void;
export function evaluateGuest(code: string, dispatch?: CapabilityBroker['call'], timeout?: number, measure?: (bytes: number) => void): Promise<unknown>;
export function runBackend(options: Options): Promise<unknown>;
export function probeBackend(manifest: Manifest, bundle: BackendArtifact): Promise<void>;
export function createDevelopmentStore(): ((method: string, args: unknown[]) => Promise<unknown>) & { snapshot(): Record<string, Record<string, unknown>> };
