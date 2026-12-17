import { z } from 'zod';

import { aiPermission, type AiPermission } from './ai.ts';
import type { AppFeatures, Manifest } from './index.ts';

const name = z
    .string()
    .max(80)
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/)
    .refine(value => !Object.hasOwn(Object.prototype, value) && value !== 'prototype');
const unique = <T>(items: T[]) => new Set(items).size === items.length;
const names = z.array(name).max(64).refine(unique);
const resources = ['catalog.list', 'schema.read', 'data.read', 'data.aggregate', 'data.scan'] as const;
export const backendPermission = z.enum([...resources, ...aiPermission.options, 'kv.read', 'kv.write', 'config.read', 'config.write', 'http.request', 'data.export']);
export type BackendPermission = z.infer<typeof backendPermission>;
const operation = z.strictObject({
    method: z.enum(['GET', 'POST']),
    path: z
        .string()
        .max(512)
        .regex(/^\/(?:[a-zA-Z0-9_~-]+(?:\.[a-zA-Z0-9_~-]+)*(?:\/[a-zA-Z0-9_~-]+(?:\.[a-zA-Z0-9_~-]+)*)*\/?)?$/),
    stream: z.boolean().optional(),
});
const bounded = (items: object) => Object.keys(items).length > 0 && Object.keys(items).length <= 64;
const service = z.strictObject({
    title: z.string().trim().min(1).max(120),
    operations: z.record(name, operation).refine(bounded),
    authentication: z.enum(['bearer', 'none']),
});
const backendMethod = z.strictObject({
    views: names.refine(items => items.length > 0),
    permissions: z.array(backendPermission).max(backendPermission.options.length).refine(unique),
    driverMethods: names.optional(),
    services: names.optional(),
});
export const catalogBackendSchema = z
    .strictObject({
        runtime: name,
        abiVersion: z.int().positive(),
        entry: z.string().regex(/^backend\/[\w-]+\.[\w-]+$/),
        contract: z.literal('backend/contract.json'),
        methods: z.record(name, backendMethod).refine(bounded),
        services: z
            .record(name, service)
            .refine(items => Object.keys(items).length <= 16)
            .optional(),
    })
    .refine(
        backend =>
            Object.values(backend.methods).every(method => {
                const network = method.permissions.includes('http.request');
                const inference = method.permissions.includes('ai.embed') || method.permissions.includes('ai.rerank');
                const exportsData = method.permissions.includes('data.export');
                return (
                    network === Boolean(method.services?.length) &&
                    (!exportsData || network || inference) &&
                    (!inference || exportsData) &&
                    (!method.permissions.includes('ai.rerank') || method.driverMethods?.includes('readRerankFields')) &&
                    (method.services ?? []).every(alias => Object.hasOwn(backend.services ?? {}, alias))
                );
            }),
        'Invalid service binding',
    );
// A future catalog can advertise an unsupported ABI without making the
// other listings unreadable. Executable manifests are always closed.
export const javascriptArtifact = { runtime: 'javascript', abiVersion: 1, entry: 'backend/index.js', contract: 'backend/contract.json' } as const;
export function supportsBackend(backend?: z.infer<typeof catalogBackendSchema>) {
    return !backend || (backend.runtime === javascriptArtifact.runtime && backend.abiVersion === javascriptArtifact.abiVersion && backend.entry === javascriptArtifact.entry);
}
export const backendManifestSchema = catalogBackendSchema.safeExtend({
    runtime: z.literal(javascriptArtifact.runtime),
    abiVersion: z.literal(javascriptArtifact.abiVersion),
    entry: z.literal(javascriptArtifact.entry),
});
export type BackendManifest = z.infer<typeof backendManifestSchema>;
export type BackendMethod = z.infer<typeof backendMethod>;
export const backendCallSchema = z.strictObject({
    method: name,
    input: z.unknown().refine(input => input !== undefined),
    stream: z.boolean(),
    viewId: name.optional(),
    locale: z.string().max(32).optional(),
});
export type BackendCall = z.infer<typeof backendCallSchema>;
export type BackendEvent = { type: 'progress' | 'chunk'; seq: number; value: unknown };
export type BackendAvailability = { methods: string[]; services: Record<string, boolean>; ai?: AiPermission[] };

type Declaration = {
    backend?: Pick<BackendManifest, 'methods'>;
    type: 'connection' | 'datasource';
    permissions?: string[];
    methods?: string[];
    capabilities?: string[];
    driver?: AppFeatures;
    workspace?: { views: { id: string }[] };
};
export function validBackend(app: Declaration) {
    const capabilities = app.type === 'connection' ? app.permissions : (app.driver?.capabilities ?? app.capabilities);
    return Object.values(app.backend?.methods ?? {}).every(
        method =>
            method.views.every(view => !app.workspace || app.workspace.views.some(v => v.id === view && 'path' in v)) &&
            method.permissions.every(perm => !resources.some(p => p === perm) || capabilities?.includes(perm)) &&
            (method.driverMethods ?? []).every(driver => app.type === 'datasource' && (app.driver?.methods ?? app.methods)?.includes(driver)),
    );
}

// The guest cannot choose scope. Resolve the page, principal, actual capabilities and any
// separate storage/network grants in the host each time, including on nested operations.
export function authorizeBackend(manifest: Manifest, viewId: string, features: AppFeatures, method: string): BackendMethod {
    const methods = manifest.backend?.methods;
    const spec = methods && Object.hasOwn(methods, method) && methods[method];
    if (
        !spec ||
        !spec.views.includes(viewId) ||
        !spec.permissions.every(perm => !resources.some(p => p === perm) || features.capabilities.some(p => p === perm)) ||
        !(spec.driverMethods ?? []).every(driver => features.methods.includes(driver))
    )
        throw new Error('FORBIDDEN');
    return spec;
}
export function backendContext(manifest: Manifest, viewId: string, features: AppFeatures, services: Record<string, boolean> = {}): BackendAvailability | undefined {
    if (!manifest.backend) return;
    const states = Object.fromEntries(Object.keys(manifest.backend.services ?? {}).map(key => [key, services[key] === true]));
    const methods = Object.keys(manifest.backend.methods).filter(key => {
        try {
            return (authorizeBackend(manifest, viewId, features, key).services ?? []).every(alias => states[alias]);
        } catch {
            return false;
        }
    });
    const ai = aiPermission.options.filter(permission => methods.some(method => manifest.backend?.methods[method].permissions.includes(permission)));
    return { methods, services: states, ...(ai.length ? { ai } : {}) };
}
