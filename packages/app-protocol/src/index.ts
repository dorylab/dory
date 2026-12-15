import { z } from 'zod';

import { connectionTarget, connectionCall, type ConnectionCall } from './connection.ts';
export * from './connection.ts';
export const HOST_API = 1;
export const supportsHostApi = (api: number) => api === HOST_API || api === 2;

export const MAX_MESSAGE = 4 * 1024 * 1024;
export const DEFAULT_ROWS = 50;
export const MAX_ROWS = 200;

export const appId = z
    .string()
    .max(128)
    .regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/);
export const version = z
    .string()
    .max(50)
    .regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/);
const key = z
    .string()
    .max(80)
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
const title = z.string().trim().min(1).max(120);
const pagePath = z
    .string()
    .max(240)
    .regex(/^\/(?:[a-zA-Z0-9_-]+\/)*$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const unique = <T>(items: T[]) => new Set(items).size === items.length;
const builtin = z.enum(['dory.explorer', 'dory.sql-console']);
export const capability = z.enum(['catalog.list', 'schema.read', 'data.scan', 'sql.query']);
export const featureSet = z.strictObject({
    capabilities: z.array(capability).refine(unique),
    methods: z.array(key).max(64).refine(unique),
});
const localView = z.strictObject({ id: key, title, path: pagePath, icon: z.literal('search').optional() });
const builtinView = z.strictObject({ id: key, builtin });
const driver = featureSet.extend({
    id: key,
    name: title,
    entry: z
        .string()
        .max(240)
        .regex(/^driver\/(?:[\w-]+\/)*[\w-]+\.cjs$/),
    fields: z.tuple([z.strictObject({ key: z.literal('directory'), kind: z.literal('directory'), required: z.literal(true) })]),
});
export const manifestSchema = z
    .strictObject({
        schemaVersion: z.literal(1),
        hostApi: z.literal([HOST_API, 2]),
        target: connectionTarget.optional(),
        id: appId,
        name: title,
        version,
        publisher: key,
        driver: driver.optional(),
        ui: z.strictObject({ root: z.literal('frontend/out'), entry: pagePath }),
        workspace: z.strictObject({
            mode: z.enum(['full', 'composed']),
            defaultView: key,
            views: z
                .array(z.union([localView, builtinView]))
                .min(1)
                .max(64),
        }),
    })
    .refine(
        m =>
            m.hostApi === 1
                ? !m.target
                : !!m.target &&
                  !m.driver &&
                  m.workspace.mode === 'composed' &&
                  m.workspace.views.every(v => 'path' in v && !['explorer', 'sql-console', 'data-import', 'apps'].includes(v.id.toLowerCase())),
        'Invalid connection extension',
    )
    .refine(
        ({ workspace: { views, defaultView } }) =>
            unique(views.map(view => view.id)) &&
            unique(views.map(view => ('path' in view ? view.path : view.builtin))) &&
            views.some(view => view.id === defaultView && 'path' in view),
        'Invalid workspace navigation',
    );

const remoteUrl = z.url({ protocol: /^https$/ }).max(2048);
export const catalogEntrySchema = z.strictObject({
    id: appId,
    name: title,
    publisher: key,
    version,
    platform: key,
    arch: key,
    hostApi: z.int().positive(),
    size: z
        .int()
        .positive()
        .max(256 * 1024 * 1024),
    sha256: digest,
    contentSha256: digest,
    url: remoteUrl,
    description: z.string().max(1000),
    changelog: z.string().max(3000),
    screenshot: remoteUrl.optional(),
    driverName: title.optional(),
    target: connectionTarget.optional(),
});
export const catalogSchema = z
    .strictObject({ schemaVersion: z.literal(1), revision: z.int().positive(), apps: z.array(catalogEntrySchema).max(1000) })
    .refine(({ apps }) => unique(apps.map(item => [item.id, item.platform, item.arch, item.hostApi].join('/'))), 'Duplicate package');

// Keep the v1 catalog strict. Optional media is a separate signed document.
const mediaEntry = z.strictObject({
    id: appId,
    sha256: digest,
    icon: z
        .base64()
        .max(4 * Math.ceil((32 * 1024) / 3))
        .optional(),
    screenshots: z
        .array(
            remoteUrl.refine(value => {
                if (!URL.canParse(value)) return false;
                const url = new URL(value);
                return !url.username && !url.password;
            }),
        )
        .max(12)
        .refine(unique),
});
export const catalogMediaSchema = z
    .strictObject({ schemaVersion: z.literal(1), revision: z.int().positive(), apps: z.array(mediaEntry).max(1000) })
    .refine(({ apps }) => unique(apps.map(item => [item.id, item.sha256].join('/'))), 'Duplicate package media');
// The desktop bridge returns validated PNG data URLs, never raw catalog bytes.
export type CatalogMedia = { id: string; sha256: string; icon?: string; screenshots: string[] };

export type Manifest = z.infer<typeof manifestSchema>;
export type AppView = Manifest['workspace']['views'][number];
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type Features = z.infer<typeof featureSet>;
export type Capability = z.infer<typeof capability>;
export type Column = { name: string; type: string; nullable?: boolean };
export type ScanPage = { rows: Record<string, unknown>[]; nextOffset: number; hasMore: boolean; total?: number };
const table = z.string().min(1).max(1024);
export const scanParams = z.strictObject({
    table,
    columns: z.array(table).min(1).max(512).refine(unique).optional(),
    offset: z.int().nonnegative().default(0),
    limit: z.int().positive().max(MAX_ROWS).default(DEFAULT_ROWS),
});
export const callSchema = z.discriminatedUnion('method', [
    z.strictObject({ method: z.literal('listTables'), params: z.strictObject({}) }),
    z.strictObject({ method: z.literal('describeTable'), params: z.strictObject({ table }) }),
    z.strictObject({ method: z.literal('scan'), params: scanParams }),
    z.strictObject({ method: z.literal('invoke'), params: z.strictObject({ method: key, args: z.record(z.string(), z.unknown()) }) }),
]);
export type DriverCall = z.input<typeof callSchema>;
export type ParsedCall = z.output<typeof callSchema>;
export function authorizeCall(features: Features, input: unknown): ParsedCall {
    const call = callSchema.parse(input);
    if (
        call.method === 'invoke'
            ? !features.methods.includes(call.params.method)
            : !features.capabilities.includes(({ listTables: 'catalog.list', describeTable: 'schema.read', scan: 'data.scan' } as const)[call.method])
    )
        throw new Error('FORBIDDEN');
    return call;
}
export function commonFeatures(declared: Features, actual: Features): Features {
    return { capabilities: declared.capabilities.filter(c => actual.capabilities.includes(c)), methods: declared.methods.filter(m => actual.methods.includes(m)) };
}
export function canOpenView(view: AppView, features: Features, sqlAuthorized = false) {
    if ('path' in view) return true;
    if (view.builtin === 'dory.sql-console') return sqlAuthorized && features.capabilities.includes('sql.query');
    return (['catalog.list', 'schema.read', 'data.scan'] as const).every(c => features.capabilities.includes(c));
}
export type DriverMethod = DriverCall['method'] | 'hello' | 'test' | 'open' | 'capabilities' | 'cancel' | 'close';
export type DriverRequest = { hostApi: 1; requestId: string; sessionId: string; method: DriverMethod; params: Record<string, unknown> };
export type DriverResponse = { hostApi: 1; requestId: string; sessionId: string } & ({ result: unknown } | { error: string });
type MaybeAsync<T> = Promise<T> | T;
export interface DriverConnection {
    capabilities(): MaybeAsync<Features>;
    listTables?(params: Record<string, never>, signal: AbortSignal): MaybeAsync<string[]>;
    describeTable?(params: { table: string }, signal: AbortSignal): MaybeAsync<Column[]>;
    scan?(params: z.output<typeof scanParams>, signal: AbortSignal): MaybeAsync<ScanPage>;
    invoke?(params: { method: string; args: Record<string, unknown> }, signal: AbortSignal): MaybeAsync<unknown>;
    close(): MaybeAsync<void>;
}
export interface AppDriver {
    hello(): MaybeAsync<Features & { hostApi: 1 }>;
    test(config: { directory: string }, signal: AbortSignal): MaybeAsync<void>;
    open(config: { directory: string }, signal: AbortSignal): MaybeAsync<DriverConnection>;
}

export type InstalledApp = { activationId?: string; manifest: Manifest; icon?: string; enabled: boolean; lastGoodVersion?: string };
export type PluginConnection = {
    id: string;
    appId: string;
    driverId: string;
    appName: string;
    name: string;
    configVersion: number;
    available?: boolean;
    directory?: DirectorySelection;
    canUpdate?: boolean;
    canDelete?: boolean;
    environment?: string | null;
};
export type AppJob = {
    appId: string;
    action: 'install' | 'update' | 'rollback';
    phase: 'preparing' | 'downloading' | 'verifying' | 'installing' | 'finishing';
    received: number;
    total: number;
};
export type AppCenterCapabilities = {
    runtime: 'desktop' | 'server' | 'disabled';
    canManageApps: boolean;
    canManageDirectories: boolean;
    directoryMode: 'local' | 'managed';
    canBindDirectory?: boolean;
    platform: string;
    arch: string;
};
export type AppProbe = { hostApi?: number; token: string; appId: string; version: string; paths: string[] };
export type AppSnapshot = {
    capabilities?: AppCenterCapabilities;
    probe?: AppProbe;
    failures?: Record<string, string>;
    impact?: Record<string, { organizations: number; connections: number }>;
    installed: InstalledApp[];
    connections: PluginConnection[];
    platform: string;
    arch: string;
    jobs?: AppJob[];
};
export type AppSession = Features & {
    canEditViews?: boolean;
    canOpenSql?: boolean;
    sessionId: string;
    connection: PluginConnection;
    manifest: Manifest;
    icon?: string;
    origin: string;
};
export type ViewState = Record<string, unknown>;
export type AppAction = 'install' | 'update' | 'rollback' | 'disable' | 'enable' | 'uninstall' | 'cancel';
export type AppEvent =
    | { type: 'changed' }
    | { type: 'progress'; appId: string; received: number; total: number }
    | { type: 'job'; job: AppJob }
    | { type: 'settled'; appId: string; error?: string }
    | { type: 'closed'; sessionId: string; reason: string };
export type DirectorySelection = { handle: string; label: string };
export type ManagedDirectory = DirectorySelection & {
    appId: string | null;
    organizationId: string | null;
    version: number;
    connections: number;
    available: boolean;
};
export type DirectoryOverview = { directories: ManagedDirectory[]; organizations: { id: string; name: string }[] };
export type DirectoryAssignment = Pick<ManagedDirectory, 'handle' | 'label' | 'organizationId' | 'version'> & { appId: string };
export type SaveConnection = { appId: string; name: string; handle: string; id?: string; environment?: string | null };
const extensionId = z.string().regex(/^ext_[a-f0-9-]{36}$/);
const requestId = z.string().min(1).max(128);
export const extensionRequest = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('open'), appId, connectionId: z.string().min(1).max(160), viewId: key }),
    z.strictObject({ action: z.literal('call'), sessionId: extensionId, requestId, call: connectionCall }),
    z.strictObject({ action: z.literal('cancel'), sessionId: extensionId, requestId }),
    z.strictObject({ action: z.literal('close'), sessionId: extensionId }),
]);
export type ExtensionRequest = z.infer<typeof extensionRequest>;
export interface AppsClient {
    openExtension(connectionId: string, appId: string, viewId: string): Promise<AppSession>;
    connectionCall(sessionId: string, requestId: string, call: ConnectionCall): Promise<unknown>;
    list(): Promise<AppSnapshot>;
    catalog(): Promise<CatalogEntry[]>;
    catalogMedia(): Promise<CatalogMedia[]>;
    manage(action: AppAction, appId: string): Promise<void>;
    chooseDirectory(): Promise<DirectorySelection | null>;
    testConnection(appId: string, handle: string): Promise<void>;
    saveConnection(input: SaveConnection): Promise<PluginConnection>;
    removeConnection(id: string): Promise<void>;
    open(id: string): Promise<AppSession>;
    call(sessionId: string, requestId: string, call: DriverCall): Promise<unknown>;
    cancel(sessionId: string, requestId: string): Promise<void>;
    close(sessionId: string): Promise<void>;
    getState(sessionId: string, viewId: string): Promise<ViewState>;
    setState(sessionId: string, viewId: string, state: ViewState): Promise<void>;
    onEvent(callback: (event: AppEvent) => void): () => void;
}
export type DesktopAppsBridge = AppsClient;
export function isPluginConnection(id?: string | null): boolean {
    return Boolean(id?.startsWith('app_'));
}
export function appEntry(organization: string, connection: PluginConnection, installed?: InstalledApp) {
    const base = '/' + encodeURIComponent(organization) + '/' + encodeURIComponent(connection.id);
    return base + '/apps/' + encodeURIComponent(installed?.manifest.workspace.defaultView ?? 'unavailable');
}
