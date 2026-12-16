import type { Manifest, PortableContract } from '@getdory/app-protocol';
import type { BackendArtifact } from './dist/runtime.mjs';

export interface Project {
    root: string;
    manifest: Manifest;
    config: {
        frontend: { toolchain: 'vite'; root: string };
        backend?: { language: string; [key: string]: unknown };
        development: { data: string; services: string };
    };
    toolchain?: BackendToolchain;
}
export interface Diagnostic {
    code: string;
    message: string;
    path?: string;
}
export interface BackendToolchain {
    readonly language: string;
    readonly artifact: { runtime: string; abiVersion: number; entry: string; contract: string };
    detect(project: Project): Promise<{ language: string; version: string; available: boolean }>;
    check(project: Project, options?: { cache?: Map<string, unknown>; backendOnly?: boolean }): Promise<Diagnostic[]>;
    generateContract(project: Project): Promise<PortableContract>;
    build(project: Project, options: { development?: boolean; verifiedContract?: PortableContract }): Promise<BackendArtifact>;
    watchFiles(project: Project): readonly string[];
}
