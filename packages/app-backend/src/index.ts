import type { z } from 'zod';
import type { AppAggregate, AppBuckets, AppPage, AppQuery, AppTop, AppType, Column, ConnectionAppView, ScanPage, TableRef, ScanInput } from '@getdory/app-protocol/core';
import type { AiEmbed, AiRerank, RetrievalModel } from '@getdory/app-protocol/core';
export type { AiEmbed, AiRerank, RetrievalModel } from '@getdory/app-protocol/core';
import type { Contract, Procedure } from './contract.js';

export { defineContract, procedure, type Contract, type Procedure } from './contract.js';

export interface BackendSignal {
    readonly aborted: boolean;
    throwIfAborted(): void;
}
export interface BackendContext<Progress = number> {
    readonly app: { id: string; name: string; version: string; locale: string; type: AppType };
    readonly connection: { id: string; name: string; driverId: string };
    readonly signal: BackendSignal;
    readonly catalog: {
        listTables(namespace?: Omit<TableRef, 'table'>): Promise<string[]>;
        describeTable(table: string | TableRef): Promise<Column[]>;
    };
    readonly views: { list(): Promise<ConnectionAppView[]> };
    readonly data: {
        query(input: AppQuery): Promise<AppPage>;
        aggregate(input: Extract<AppAggregate, { kind: 'histogram' }>): Promise<AppBuckets>;
        aggregate(input: Extract<AppAggregate, { kind: 'top' }>): Promise<AppTop>;
        aggregate(input: AppAggregate): Promise<AppBuckets | AppTop>;
        scan(input: ScanInput): Promise<ScanPage>;
    };
    readonly driver: { invoke<T = unknown>(method: string, args: Record<string, unknown>): Promise<T> };
    readonly kv: {
        get<T = unknown>(key: string): Promise<T | null>;
        set(key: string, value: unknown, options?: { ttlMs?: number }): Promise<void>;
        delete(key: string): Promise<void>;
        list(prefix?: string): Promise<string[]>;
    };
    readonly config: {
        get<T = unknown>(key: string): Promise<{ value: T | null; version: number }>;
        set(key: string, value: unknown, options: { expectedVersion: number }): Promise<{ version: number }>;
    };
    readonly ai: {
        listModels(input?: Record<string, never>): Promise<RetrievalModel[]>;
        embed(input: AiEmbed): Promise<number[]>;
        rerank(input: AiRerank): Promise<{ index: number; score: number }[]>;
    };
    readonly http: {
        request(service: string, operation: string, options?: { body?: unknown }): Promise<unknown>;
        stream(service: string, operation: string, options?: { body?: unknown }): AsyncIterable<string>;
    };
    progress(value: Progress): Promise<void>;
    log(level: 'debug' | 'info' | 'warn' | 'error', message: string): Promise<void>;
}

type Progress<P extends Procedure> = P extends { progress: infer S extends z.ZodType } ? z.output<S> : number;
type Output<P extends Procedure> = z.output<P['output']>;
type Handler<P extends Procedure> = (
    ctx: BackendContext<Progress<P>>,
    input: z.output<P['input']>,
) => P extends { chunk: infer S extends z.ZodType } ? AsyncGenerator<z.output<S>, Output<P>, unknown> : Promise<Output<P>> | Output<P>;
export type BackendHandlers<C extends Contract> = { [M in keyof C]: Handler<C[M]> };

export function defineBackend<C extends Contract>(contract: C, handlers: BackendHandlers<NoInfer<C>>) {
    return { contract, handlers };
}
