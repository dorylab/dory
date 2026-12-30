import { z } from 'zod';
import type { DriverConfig, StorageChoice, ObjectLocation, RemoteLocation, RemoteDraft } from './object-storage.ts';
export * from './object-storage.ts';

import { catalogBackendSchema, javascriptArtifact, backendManifestSchema, validBackend, type BackendCall, type BackendEvent, type BackendAvailability } from './backend.ts';
export * from './backend.ts';
export * from './ai.ts';
import { taskCommand, mutationPolicy, PREPARE_BATCH, TASKS_MIN_HOST } from './tasks.ts';
export * from './tasks.ts';
export { saveTextDownload } from './download.ts';
export * from './contract.ts';
import { connectionPermission, connectionTarget, connectionCall, type ConnectionPermission, type ConnectionCall, type AppViewConfig } from './connection.ts';
export * from './connection.ts';
export * from './results.ts';
export * from './analysis.ts';
export { analyticRead } from './analytic-read.ts';
export const APP_API_VERSION = 1;
export const DRIVER_PROTOCOL_VERSION = 1;
export const REMOTE_API_VERSION = 2;
export const supportsApiVersion = (api: number) => api === APP_API_VERSION || api === REMOTE_API_VERSION;

export const REMOTE_SQL_TIMEOUT_MS = 5 * 60_000;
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
// Highest host release understood by this SDK. Keep in sync with the
// matching Desktop/Web release. Future catalog entries remain readable.
export const EXPLORER_DRIVER_MIN_HOST = '0.44.0';
export const ANALYSIS_MIN_HOST = '0.45.0';
export const ANALYTIC_SQL_MIN_HOST = '0.46.0';
export const APP_HOST_VERSION = TASKS_MIN_HOST;
const analyticDialect = z.enum(['mysql', 'postgres', 'sqlite', 'trino', 'presto']);
export type AnalyticDialect = z.infer<typeof analyticDialect>;
function atLeast(actual: string, minimum: string) {
    const parts = minimum.split('.').map(Number);
    for (const [i, current] of actual.split('.').map(Number).entries()) {
        if (current !== parts[i]) return current > parts[i];
    }
    return true;
}
export function supportsHostVersion(minimum?: string) {
    return minimum === undefined || (version.safeParse(minimum).success && atLeast(APP_HOST_VERSION, minimum));
}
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
export const BUILTIN_VIEW_ORDER = ['dory.sql-console', 'dory.explorer'] as const;
const builtin = z.enum(BUILTIN_VIEW_ORDER);
export const dataMethods = ['query', 'insert', 'update', 'delete'] as const;
export type DataMethod = (typeof dataMethods)[number];
export function isDataMethod(method: string): method is DataMethod {
    return dataMethods.some(name => name === method);
}
export function isDataMutation(method: string): method is Exclude<DataMethod, 'query'> {
    return isDataMethod(method) && method !== 'query';
}
export const capability = z.enum([
    'catalog.list',
    'catalog.databases',
    'schema.read',
    'data.scan',
    'data.query',
    'data.insert',
    'data.update',
    'data.delete',
    'data.snapshots',
    'sql.query',
    'sql.execute',
    'sql.write',
]);
export const featureSet = z.strictObject({
    capabilities: z.array(capability).refine(unique),
    methods: z.array(key).max(64).refine(unique),
});
const localizedTitles = z.strictObject({ zh: title.optional(), ja: title.optional(), es: title.optional() });
const localView = z.strictObject({ id: key, title, titleI18n: localizedTitles.optional(), path: pagePath, icon: z.literal('search').optional() });

export function localizedViewTitle(view: Pick<z.infer<typeof localView>, 'title' | 'titleI18n'>, locale: string): string {
    const [language] = locale.toLowerCase().split(/[-_]/);
    if (language === 'zh' || language === 'ja' || language === 'es') return view.titleI18n?.[language] ?? view.title;
    return view.title;
}

const builtinView = z.strictObject({ id: key, builtin });
const remoteKey = key.refine(k => !Object.hasOwn(Object.prototype, k) && k !== 'prototype');
const remoteField = z
    .strictObject({
        key: remoteKey,
        kind: z.enum(['text', 'password', 'number', 'boolean', 'select', 'textarea']),
        label: title,
        labelI18n: localizedTitles.optional(),
        required: z.boolean().optional(),
        options: z.array(title).min(1).max(32).refine(unique).optional(),
        when: z.strictObject({ key: remoteKey, value: title }).optional(),
    })
    .refine(f => (f.kind === 'select') === !!f.options);
export type RemoteField = z.infer<typeof remoteField>;
export const remoteValues = z.record(remoteKey, z.string().max(65536)).refine(v => Object.keys(v).length <= 32);
export type RemoteValues = z.infer<typeof remoteValues>;
export type RemoteConfig = { remote: RemoteValues; preview?: boolean };
const pem = z.string().trim().min(1).max(65536);
const sshAuth = {
    host: z
        .string()
        .trim()
        .min(1)
        .max(253)
        .regex(/^[^\s/\\]+$/),
    port: z.int().min(1).max(65535),
    username: title,
    fingerprint: z
        .string()
        .trim()
        .regex(/^SHA256:[a-zA-Z0-9+/]{43}=?$/),
};
export const remoteNetworkSchema = z.strictObject({
    ssh: z
        .discriminatedUnion('authMethod', [
            z.strictObject({ ...sshAuth, authMethod: z.literal('password'), password: z.string().min(1).max(65536) }),
            z.strictObject({ ...sshAuth, authMethod: z.literal('private_key'), privateKey: pem, passphrase: z.string().max(65536).optional() }),
        ])
        .optional(),
    tls: z
        .strictObject({
            caCertificateContent: pem.optional(),
            clientCertificateContent: pem.optional(),
            clientPrivateKeyContent: pem.optional(),
            clientPrivateKeyPassphrase: z.string().max(65536).optional(),
        })
        .refine(tls => !!tls.clientCertificateContent === !!tls.clientPrivateKeyContent && (!tls.clientPrivateKeyPassphrase || !!tls.clientPrivateKeyContent))
        .optional(),
});
export type RemoteNetwork = z.infer<typeof remoteNetworkSchema>;
export type RemoteConnectionConfig = RemoteConfig & { network?: RemoteNetwork };
export type DriverNetwork = { fetch: (url: string, init?: RequestInit) => Promise<Response> };

export function checkedRemote(fields: RemoteField[], input: unknown): RemoteConfig {
    const values = remoteValues.safeParse(input);
    if (!values.success || !fields.length) throw Error('INVALID_REQUEST');
    const remote: RemoteValues = {};
    for (const f of fields) {
        if (f.when && remote[f.when.key] !== f.when.value) continue;
        const v = values.data[f.key];
        if (!v) {
            if (f.required) throw Error('INVALID_REQUEST');
            continue;
        }
        if ((f.options && !f.options.includes(v)) || (f.kind === 'number' && !Number.isFinite(Number(v))) || (f.kind === 'boolean' && !['true', 'false'].includes(v)))
            throw Error('INVALID_REQUEST');
        remote[f.key] = v;
    }
    return { remote };
}
export function checkedRemoteConnection(manifest: Manifest, input: unknown, network?: unknown): RemoteConnectionConfig {
    const fields = remoteFieldsOf(manifest);
    if (!fields) throw Error('INVALID_REQUEST');
    const config = checkedRemote(fields, input);
    if (network === undefined) return config;
    const parsed = remoteNetworkSchema.safeParse(network);
    if (manifest.type !== 'datasource' || !manifest.driver.httpEndpoint || !parsed.success) throw Error('INVALID_REQUEST');
    return { ...config, network: parsed.data };
}
const remoteFields = z
    .array(remoteField)
    .min(1)
    .max(32)
    .refine(fs => unique(fs.map(f => f.key)) && fs.every((f, i) => !f.when || fs.slice(0, i).some(prev => prev.key === f.when?.key && prev.options?.includes(f.when.value))));
// A workspace can select a declared site by ID, never supply a destination.
const browserOrigin = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const validOrigin = (value: string) => browserOrigin.test(value) && !value.endsWith('.localhost') && !value.endsWith('.local');
const browserPage = z
    .string()
    .max(1024)
    .refine(value => {
        const url = URL.parse(value);
        return !!url && validOrigin(url.origin) && value === url.origin + url.pathname && !url.pathname.startsWith('//');
    });
const browserSite = z
    .strictObject({
        id: key,
        home: browserPage,
        login: browserPage,
        resourceOrigins: z.array(z.string().max(260).refine(validOrigin)).max(16).refine(unique),
    })
    .refine(site => site.home !== site.login);
export type BrowserSite = z.infer<typeof browserSite>;

const driver = featureSet
    .extend({
        mutations: mutationPolicy.optional(),
        // Optional bounded, source-specific reads. CRUD needs no custom method list.
        reads: z
            .array(z.strictObject({ method: key, description: z.string().trim().min(1).max(1024) }))
            .max(64)
            .optional(),
        // Legacy v5 manifests only.
        work: z
            .array(z.strictObject({ method: key, description: z.string().trim().min(1).max(1024) }))
            .max(64)
            .optional(),
        browserSites: z
            .array(browserSite)
            .min(1)
            .max(16)
            .refine(sites => unique(sites.map(site => site.id)))
            .optional(),
        id: key,
        name: title,
        entry: z.literal('driver/index.cjs'),
        fields: z.union([
            z.tuple([z.strictObject({ key: z.literal('directory'), kind: z.literal('directory'), required: z.literal(true) })]),
            z.tuple([z.strictObject({ key: z.literal('remote'), kind: z.literal('remote'), required: z.literal(true) })]),
            remoteFields,
        ]),
        httpEndpoint: remoteKey.optional(),
        analyticDialect: analyticDialect.optional(),
    })
    .refine(driver => {
        const methods = [...(driver.work ?? []), ...(driver.reads ?? [])].map(entry => entry.method);
        const policy = driver.mutations;
        if (policy) {
            const hooks = [policy.verify, policy.batch?.planner].filter((v): v is string => !!v);
            if (!driver.capabilities.includes('data.query') || !driver.capabilities.some(c => ['data.insert', 'data.delete', 'data.update'].includes(c))) return false;
            if (
                policy.batch &&
                (driver.capabilities.includes('data.snapshots') ||
                    !driver.capabilities.some(c => c === 'data.delete' || c === 'data.update') ||
                    driver.methods.includes(PREPARE_BATCH))
            )
                return false;
            if (
                !unique(hooks) ||
                hooks.some(
                    m =>
                        !driver.methods.includes(m) ||
                        methods.includes(m) ||
                        isDataMethod(m) ||
                        isWorkWrite(m) ||
                        isWorkVerifier(m) ||
                        sqlMethodAccess(m) ||
                        ['scan', 'executeSql', 'listTables', 'listDatabases', 'describeTable', 'browserSession', 'collectWithBrowser'].includes(m),
                )
            )
                return false;
        }
        return (
            unique(methods) &&
            (!driver.reads || driver.reads.every(entry => !isWorkWrite(entry.method) && !isDataMethod(entry.method))) &&
            (!driver.capabilities.includes('data.snapshots') || driver.capabilities.includes('data.query')) &&
            methods.every(
                method =>
                    driver.methods.includes(method) &&
                    (!sqlMethodAccess(method) ||
                        (sqlMethodAccess(method) === 'sql.execute' && driver.capabilities.includes('sql.execute') && driver.reads?.some(read => read.method === method))) &&
                    !isWorkVerifier(method) &&
                    !['listDatabases', 'listTables', 'describeTable', 'scan', 'executeSql', 'browserSession', 'collectWithBrowser', 'snapshotSqlPage', 'querySnapshotSql'].includes(
                        method,
                    ),
            ) &&
            driver.methods.every(method => !isWorkWrite(method) || methods.includes(method)) &&
            driver.methods.every(method => !isWorkVerifier(method) || methods.some(write => isWorkWrite(write) && workVerifierFor(write) === method))
        );
    }, 'Invalid driver capabilities or reserved, duplicate or undeclared method')
    .refine(
        driver => !driver.browserSites || (driver.capabilities.includes('data.scan') && driver.methods.includes('browserSession') && driver.methods.includes('collectWithBrowser')),
        'Browser sessions require data.scan and both browser methods',
    );
const common = {
    id: appId,
    name: title,
    publisher: key,
    version,
    minHostVersion: version.optional(),
};
const application = {
    ...common,
    backend: backendManifestSchema.optional(),
    schemaVersion: z.literal(2),
    apiVersion: z.union([z.literal(APP_API_VERSION), z.literal(REMOTE_API_VERSION)]),
    ui: z.strictObject({ root: z.literal('frontend/out'), entry: pagePath }),
};
const workspace = z.strictObject({
    mode: z.enum(['full', 'composed']),
    defaultView: key,
    views: z
        .array(z.union([localView, builtinView]))
        .min(1)
        .max(64),
});
const extension = {
    type: z.literal('connection'),
    target: connectionTarget,
    permissions: z.array(connectionPermission).min(1).refine(unique),
};
const reserved = new Set(['explorer', 'sql-console', 'data-import', 'apps', 'work']);
export const manifestSchema = z
    .discriminatedUnion('type', [
        z.strictObject({ ...application, type: z.literal('datasource'), driver, workspace: workspace.extend({ standalone: z.boolean().optional() }) }),
        z.strictObject({
            ...application,
            ...extension,
            workspace: workspace.extend({
                mode: z.literal('composed'),
                views: z
                    .array(localView.refine(v => !reserved.has(v.id.toLowerCase())))
                    .min(1)
                    .max(64),
            }),
        }),
    ])
    .refine(app => {
        const { views, defaultView, mode } = app.workspace;
        if (!unique(views.map(view => view.id)) || !unique(views.map(view => ('path' in view ? view.path : view.builtin)))) return false;
        const entry = views.find(view => view.id === defaultView);
        if (!entry) return false;
        if ('path' in entry) return true;
        // The native entry skips iframe startup. Never allow local pages to be hidden behind it.
        if (app.type !== 'datasource' || mode !== 'composed' || entry.builtin !== 'dory.explorer') return false;
        if (!views.every(view => 'builtin' in view && canOpenView(view, app.driver, true))) return false;
        // Existing SQL workspaces keep their original host compatibility and catalog requirements.
        if (app.driver.capabilities.includes('sql.execute')) return app.apiVersion === REMOTE_API_VERSION && app.driver.capabilities.includes('catalog.databases');
        return !!app.minHostVersion && atLeast(app.minHostVersion, EXPLORER_DRIVER_MIN_HOST);
    }, 'Invalid workspace navigation')
    .refine(
        m =>
            m.apiVersion === REMOTE_API_VERSION
                ? m.type === 'datasource' && m.driver.fields[0]?.kind !== 'directory' && m.driver.fields[0]?.kind !== 'remote' && !m.backend
                : m.type === 'connection' || m.driver.fields[0]?.kind === 'directory' || (m.driver.fields[0]?.kind === 'remote' && !m.backend),
        'Remote data sources require API v2',
    )
    .refine(
        m => m.type !== 'datasource' || !m.workspace.standalone || (m.driver.fields[0]?.kind === 'directory' && !m.backend),
        'Standalone workspaces require a directory driver without connection-bound backend services',
    )
    .refine(
        m =>
            m.type !== 'datasource' ||
            m.driver.httpEndpoint === undefined ||
            (m.apiVersion === REMOTE_API_VERSION && m.driver.fields.some(f => f.kind === 'text' && f.required && f.key === m.driver.httpEndpoint)),
        'The HTTP endpoint must be a required text field of a remote driver',
    )
    .refine(
        app =>
            app.type !== 'datasource' || !app.driver.reads?.some(read => sqlMethodAccess(read.method)) || (!!app.minHostVersion && atLeast(app.minHostVersion, ANALYSIS_MIN_HOST)),
        'SQL-backed Work reads require an analysis-compatible host',
    )
    .refine(
        app =>
            app.type !== 'datasource' ||
            !app.driver.analyticDialect ||
            (app.apiVersion === REMOTE_API_VERSION &&
                !!app.minHostVersion &&
                atLeast(app.minHostVersion, ANALYTIC_SQL_MIN_HOST) &&
                app.driver.capabilities.includes('sql.execute') &&
                !app.driver.capabilities.includes('sql.write')),
        'Analytic SQL requires a compatible read-only remote driver',
    )
    .refine(
        app => app.type !== 'datasource' || !app.driver.mutations || (!!app.minHostVersion && atLeast(app.minHostVersion, TASKS_MIN_HOST)),
        'Driver mutations require a compatible host',
    )
    .refine(validBackend, 'Invalid backend scope')
    .refine(app => supportsHostVersion(app.minHostVersion), 'Unsupported Dory host version');

const sourceFields = {
    $schema: z.literal('./.dory/generated/manifest.schema.json').optional(),
    backend: z.strictObject({ methods: backendManifestSchema.shape.methods, services: backendManifestSchema.shape.services }).optional(),
};
export const projectManifestSchema = z.discriminatedUnion('type', [manifestSchema.options[0].extend(sourceFields), manifestSchema.options[1].extend(sourceFields)]);
export const projectConfigSchema = z.strictObject({
    $schema: z.literal('./.dory/generated/config.schema.json').optional(),
    frontend: z.strictObject({ toolchain: z.literal('vite'), root: z.literal('frontend') }).optional(),
    backend: z.strictObject({ language: z.literal('typescript'), entry: z.literal('backend/src/index.ts'), contract: z.literal('shared/contract.ts') }).optional(),
    development: z.strictObject({ data: z.literal('fixtures/data'), services: z.literal('fixtures/services') }),
});
export function resolveProjectManifest(input: unknown, artifact = javascriptArtifact) {
    const { $schema, backend, ...rest } = projectManifestSchema.parse(input);
    return manifestSchema.parse(backend ? { ...rest, backend: { ...backend, ...artifact } } : rest);
}
export function editorSchemas() {
    const options = { target: 'draft-2020-12', io: 'input' } as const;
    return { manifest: z.toJSONSchema(projectManifestSchema, options), config: z.toJSONSchema(projectConfigSchema, options) };
}

const remoteUrl = z.url({ protocol: /^https$/ }).max(2048);
const release = {
    ...common,
    backend: catalogBackendSchema.optional(),
    platform: key,
    arch: key,
    apiVersion: z.int().positive(),
    size: z
        .int()
        .positive()
        .max(256 * 1024 * 1024),
    sha256: digest,
    contentSha256: digest,
    contractSha256: digest.optional(),
    url: remoteUrl,
    description: z.string().max(1000),
    changelog: z.string().max(3000),
    screenshot: remoteUrl.optional(),
};
export const catalogEntrySchema = z
    .discriminatedUnion('type', [
        z.strictObject({ ...release, type: z.literal('datasource'), driverId: key, driverName: title, ...featureSet.shape }),
        z.strictObject({ ...release, ...extension }),
    ])
    .refine(validBackend, 'Invalid backend scope')
    .refine(entry => Boolean(entry.backend) === Boolean(entry.contractSha256), 'Contract digest must accompany Backend metadata');
export const catalogSchema = z
    .strictObject({ schemaVersion: z.literal(2), revision: z.int().positive(), apps: z.array(catalogEntrySchema).max(1000) })
    .refine(({ apps }) => unique(apps.map(item => [item.id, item.platform, item.arch, item.apiVersion].join('/'))), 'Duplicate package');

// Optional media is a separate signed document.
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
    .strictObject({ schemaVersion: z.literal(2), revision: z.int().positive(), apps: z.array(mediaEntry).max(1000) })
    .refine(({ apps }) => unique(apps.map(item => [item.id, item.sha256].join('/'))), 'Duplicate package media');
// The desktop bridge returns validated PNG data URLs, never raw catalog bytes.
export type CatalogMedia = { id: string; sha256: string; icon?: string; screenshots: string[] };

export type Manifest = z.infer<typeof manifestSchema>;
export function remoteFieldsOf(manifest?: Manifest): RemoteField[] | undefined {
    if (manifest?.type !== 'datasource' || manifest.apiVersion !== REMOTE_API_VERSION) return;
    return manifest.driver.fields.filter((field): field is RemoteField => field.kind !== 'directory' && field.kind !== 'remote');
}
export type AppType = Manifest['type'];
export type DataSourceAppManifest = Extract<Manifest, { type: 'datasource' }>;
export function supportsStandalone(manifest: Manifest) {
    if (manifest.type !== 'datasource' || manifest.driver.fields[0]?.kind !== 'directory' || manifest.backend) return false;
    // Web Data shipped before the standalone flag. Match both stable identifiers.
    return manifest.workspace.standalone ?? (manifest.id === 'local.opencli-studio' && manifest.driver.id === 'local-opencli-studio');
}

export type ConnectionAppManifest = Extract<Manifest, { type: 'connection' }>;
export type AppView = z.infer<typeof workspace>['views'][number];
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type Features = z.infer<typeof featureSet>;
export type Capability = z.infer<typeof capability>;
export type AppCapability = Capability | ConnectionPermission;
export type AppFeatures = { capabilities: AppCapability[]; methods: string[] };
import type { Column, ScanPage, RemoteSqlResult } from './core.ts';
export type { Column, ScanPage, ScanInput, RemoteSqlResult } from './core.ts';
const table = z.string().min(1).max(1024);
const database = table.optional();
export const remoteSqlParams = z.strictObject({
    sql: z.string().trim().min(1).max(32768),
    database,
    limit: z.int().min(1).max(1000).default(1000),
});
export const remoteSqlResult = z
    .strictObject({
        columns: z.array(z.strictObject({ name: table, type: table, nullable: z.boolean().optional() })).max(512),
        rows: z.array(z.array(z.json()).max(512)).max(1000),
        truncated: z.boolean(),
        affectedRows: z.int().nonnegative().optional(),
    })
    .refine(({ columns, rows }) => rows.every(row => row.length === columns.length));
export const scanParams = z.strictObject({
    table,
    database,
    columns: z.array(table).min(1).max(512).refine(unique).optional(),
    offset: z.int().nonnegative().default(0),
    limit: z.int().positive().max(MAX_ROWS).default(DEFAULT_ROWS),
});
const recordId = z.union([z.string().min(1).max(1024), z.int(), z.record(key.or(z.literal('$oid')), z.string().max(1024)).refine(v => Object.keys(v).length > 0)]);
const recordVersion = z.union([z.int().nonnegative(), z.string().min(1).max(1024), z.record(key, z.union([z.int(), z.string().max(1024)]))]);
const values = z.record(z.string().min(1).max(1024), z.json()).refine(v => Object.keys(v).length > 0);
const recordTarget = { table, id: recordId, version: recordVersion };
export const queryParams = z
    .strictObject({
        table,
        id: recordId.optional(),
        version: z.int().positive().optional(),
        filter: z.record(z.string().min(1).max(1024), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
        limit: z.int().min(1).max(50).default(20),
    })
    .refine(p => p.id === undefined || p.filter === undefined);
export const insertParams = z.strictObject({ table, id: recordId.optional(), version: z.int().positive().optional(), values });
export const updateParams = z.strictObject({ ...recordTarget, values });
export const deleteParams = z.strictObject(recordTarget);
export const queryResult = z.strictObject({
    rows: z.array(z.strictObject({ id: recordId, values: z.record(z.string(), z.json()), version: recordVersion.optional() })).max(50),
    hasMore: z.boolean(),
    version: z.int().positive().optional(),
    total: z.int().nonnegative().optional(),
});
export const mutationResult = z.strictObject({ affected: z.int().min(0).max(1) });
export type QueryParams = z.output<typeof queryParams>;
export type QueryResult = z.output<typeof queryResult>;
// Drivers can return native objects at this boundary. Only validated JSON reaches callers.
export type DriverQueryPage = Omit<QueryResult, 'rows'> & { rows: { id: QueryResult['rows'][number]['id']; values: Record<string, unknown>; version?: UpdateParams['version'] }[] };
export type InsertParams = z.output<typeof insertParams>;
export type UpdateParams = z.output<typeof updateParams>;
export type DeleteParams = z.output<typeof deleteParams>;
export type MutationResult = z.output<typeof mutationResult>;

export const mutationCommand = z.discriminatedUnion('method', [
    z.strictObject({ method: z.literal('insert'), params: insertParams }),
    z.strictObject({ method: z.literal('update'), params: updateParams }),
    z.strictObject({ method: z.literal('delete'), params: deleteParams }),
]);
export const pluginTaskRequest = z.union([taskCommand, z.strictObject({ op: z.literal('change'), change: mutationCommand })]);
export const callSchema = z.discriminatedUnion('method', [
    z.strictObject({ method: z.literal('listDatabases'), params: z.strictObject({}) }),
    z.strictObject({ method: z.literal('listTables'), params: z.strictObject({ database }) }),
    z.strictObject({ method: z.literal('describeTable'), params: z.strictObject({ table, database, metadata: z.literal(true).optional() }) }),
    z.strictObject({ method: z.literal('scan'), params: scanParams }),
    z.strictObject({ method: z.literal('query'), params: queryParams }),
    ...mutationCommand.options,
    z.strictObject({ method: z.literal('executeSql'), params: remoteSqlParams }),
    z.strictObject({ method: z.literal('invoke'), params: z.strictObject({ method: key, args: z.record(z.string(), z.unknown()) }) }),
]);
export type DriverCall = z.input<typeof callSchema>;
export type MutationCommand = z.input<typeof mutationCommand>;
export type MutationResponse = { verdict: 'matched' | 'mismatch' | 'inconclusive' | 'unchanged' };
export type ParsedCall = z.output<typeof callSchema>;
// Reserved method namespaces let a driver expose fixed operations without
// giving a custom view access to the console's arbitrary SQL entry point.
export function sqlMethodAccess(method: unknown) {
    if (typeof method !== 'string') return;
    if (method.startsWith('sqlRead_')) return 'sql.execute';
    if (method.startsWith('sqlWrite_')) return 'sql.write';
}

function canInvokeSql(capabilities: AppFeatures['capabilities'], method: string) {
    const required = sqlMethodAccess(method);
    return !required || (capabilities.includes('sql.execute') && capabilities.includes(required));
}

export function isWorkWrite(method: string) {
    return method.startsWith('workWrite_');
}

// A verifier accepts the same arguments as its paired write, but never a write grant.
// Only the verdict is allowed across the Work boundary.
export function isWorkVerifier(method: string) {
    return method.startsWith('workVerify_');
}

export function workVerifierFor(write: string) {
    if (!isWorkWrite(write)) throw Error('FORBIDDEN');
    return 'workVerify_' + write.slice('workWrite_'.length);
}

export const workVerificationSchema = z.strictObject({ verdict: z.enum(['matched', 'mismatch', 'inconclusive']) });
export type WorkVerificationResult = z.infer<typeof workVerificationSchema>;

export function validateDataTarget(call: ParsedCall, snapshots: boolean) {
    if (call.method === 'insert') {
        if (snapshots ? call.params.version === undefined || call.params.id !== undefined : call.params.id === undefined || call.params.version !== undefined)
            throw Error('INVALID_REQUEST');
    }
    if (snapshots && (call.method === 'update' || call.method === 'delete') && (typeof call.params.version !== 'number' || call.params.version < 1)) throw Error('INVALID_REQUEST');
    if (!snapshots && call.method === 'query' && call.params.version !== undefined) throw Error('INVALID_REQUEST');
}

export function authorizeCall(features: AppFeatures, input: unknown, nativeConsole = false, allowMutation = false): ParsedCall {
    const call = callSchema.parse(input);
    if ((call.method === 'invoke' ? isWorkWrite(call.params.method) : isDataMutation(call.method)) !== allowMutation) throw new Error('FORBIDDEN');
    validateDataTarget(call, features.capabilities.includes('data.snapshots'));
    if (call.method === 'executeSql' && !nativeConsole) throw new Error('FORBIDDEN');
    if ('database' in call.params && call.params.database !== undefined && call.method !== 'executeSql' && !features.capabilities.includes('catalog.databases'))
        throw new Error('FORBIDDEN');
    if (
        call.method === 'invoke'
            ? !features.methods.includes(call.params.method) || !canInvokeSql(features.capabilities, call.params.method)
            : !features.capabilities.includes(
                  (
                      {
                          listDatabases: 'catalog.databases',
                          listTables: 'catalog.list',
                          describeTable: 'schema.read',
                          scan: 'data.scan',
                          query: 'data.query',
                          insert: 'data.insert',
                          update: 'data.update',
                          delete: 'data.delete',
                          executeSql: 'sql.execute',
                      } as const
                  )[call.method],
              )
    )
        throw new Error('FORBIDDEN');
    return call;
}
export function grantedDriverFeatures(features: Features, sqlRead: boolean, sqlWrite = false): Features {
    const capabilities = features.capabilities.filter(cap =>
        cap === 'data.insert' || cap === 'data.update' || cap === 'data.delete'
            ? sqlRead && sqlWrite
            : cap === 'sql.write'
              ? sqlRead && sqlWrite && features.capabilities.includes('sql.execute')
              : (cap !== 'sql.query' && cap !== 'sql.execute') || sqlRead,
    );
    return { ...features, capabilities, methods: features.methods.filter(method => canInvokeSql(capabilities, method) && (!isWorkWrite(method) || (sqlRead && sqlWrite))) };
}
export function commonFeatures(declared: Features, actual: Features): Features {
    return { capabilities: declared.capabilities.filter(c => actual.capabilities.includes(c)), methods: declared.methods.filter(m => actual.methods.includes(m)) };
}
// The host grants querySnapshotSql after permission and DuckDB checks. The
// native workspace also needs to list tables and describe each pinned version.
export function hasSnapshotConsole(session: AppSession) {
    return (
        session.manifest.type === 'datasource' &&
        session.capabilities.includes('catalog.list') &&
        session.capabilities.includes('data.scan') &&
        session.capabilities.includes('sql.query') &&
        session.methods.includes('describeSnapshot') &&
        session.methods.includes('querySnapshotSql') &&
        session.methods.includes('snapshotSqlPage') &&
        session.manifest.workspace.views.some(view => 'builtin' in view && view.builtin === 'dory.sql-console')
    );
}
export function getAvailableBuiltinViews(session: AppSession) {
    return BUILTIN_VIEW_ORDER.filter(id => session.manifest.workspace.views.some(view => 'builtin' in view && view.builtin === id && canOpenSessionView(view, session)));
}
export function hasRemoteConsole(session: AppSession) {
    return (
        session.manifest.type === 'datasource' &&
        session.capabilities.includes('sql.execute') &&
        session.manifest.workspace.views.some(view => 'builtin' in view && view.builtin === 'dory.sql-console')
    );
}
export function isRemoteConsolePage(session: AppSession, page?: string) {
    return (
        hasRemoteConsole(session) &&
        (page === 'dory.sql-console' || session.manifest.workspace.views.some(view => 'builtin' in view && view.builtin === 'dory.sql-console' && view.id === page))
    );
}
export function canOpenSessionView(view: AppView, session: AppSession) {
    return canOpenView(view, session, hasSnapshotConsole(session) || hasRemoteConsole(session));
}
export function canOpenView(view: AppView, features: AppFeatures, sqlAuthorized = false) {
    if ('path' in view) return true;
    if (view.builtin === 'dory.sql-console') return sqlAuthorized && (features.capabilities.includes('sql.query') || features.capabilities.includes('sql.execute'));
    return (['catalog.list', 'schema.read', 'data.scan'] as const).every(c => features.capabilities.includes(c));
}
export type DriverMethod = DriverCall['method'] | 'hello' | 'test' | 'open' | 'capabilities' | 'cancel' | 'close';
// Only a trusted host may supply this transient context. It is deliberately absent from DriverCall.
export type DriverInvocationContext = { browser: { site: string; endpoint: string }; workWrite?: never } | { workWrite: true; browser?: never };
export type DriverRequest = {
    context?: DriverInvocationContext;
    protocolVersion: typeof DRIVER_PROTOCOL_VERSION;
    requestId: string;
    sessionId: string;
    method: DriverMethod;
    params: Record<string, unknown>;
};
export type DriverResponse = { protocolVersion: typeof DRIVER_PROTOCOL_VERSION; requestId: string; sessionId: string } & ({ result: unknown } | { error: string });
type MaybeAsync<T> = Promise<T> | T;
export interface DriverConnection {
    capabilities(): MaybeAsync<Features>;
    listDatabases?(params: Record<string, never>, signal: AbortSignal): MaybeAsync<{ database: string }[]>;
    listTables?(params: { database?: string }, signal: AbortSignal): MaybeAsync<string[]>;
    describeTable?(params: { table: string; database?: string }, signal: AbortSignal): MaybeAsync<Column[]>;
    executeSql?(params: z.output<typeof remoteSqlParams> & { readOnly: boolean }, signal: AbortSignal): MaybeAsync<RemoteSqlResult>;
    scan?(params: z.output<typeof scanParams>, signal: AbortSignal): MaybeAsync<ScanPage>;
    query?(params: QueryParams, signal: AbortSignal): MaybeAsync<DriverQueryPage>;
    insert?(params: InsertParams, signal: AbortSignal): MaybeAsync<MutationResult>;
    update?(params: UpdateParams, signal: AbortSignal): MaybeAsync<MutationResult>;
    delete?(params: DeleteParams, signal: AbortSignal): MaybeAsync<MutationResult>;
    invoke?(params: { method: string; args: Record<string, unknown> }, signal: AbortSignal, context?: DriverInvocationContext): MaybeAsync<unknown>;
    close(): MaybeAsync<void>;
}
export interface AppDriver<Config extends DriverConfig | RemoteConfig = DriverConfig> {
    hello(): MaybeAsync<Features & { protocolVersion: typeof DRIVER_PROTOCOL_VERSION }>;
    test(config: Config, signal: AbortSignal, network?: DriverNetwork): MaybeAsync<void>;
    open(config: Config, signal: AbortSignal, network?: DriverNetwork): MaybeAsync<DriverConnection>;
}

export type AppInstallSource = 'catalog' | 'local';
export function validBuildPath(path: string) {
    const parts = path.split('/');
    return (
        path.length <= 1024 &&
        parts.length <= 48 &&
        !/[\\:]/.test(path) &&
        !Array.from(path).some(char => char.charCodeAt(0) < 32) &&
        !parts.some(part => !part || part.startsWith('.') || part.toLowerCase().endsWith('.asar')) &&
        !/\.(?:map|pem|pfx|p12|key|[mc]?tsx?|jsx)$/i.test(path) &&
        /^(?:dory\.manifest\.json|frontend\/out\/.+|driver\/(?:index\.cjs|node_modules\/.+)|backend\/(?:index\.js|contract\.json)|assets\/.+)$/.test(path)
    );
}

export type LocalImportKind = 'archive' | 'folder';
export type LocalCandidate = { token: string; manifest: Manifest; icon?: string; contentSha256: string };
export type InstalledApp = { source?: AppInstallSource; activationId?: string; manifest: Manifest; icon?: string; enabled: boolean; lastGoodVersion?: string };
export type PluginConnection = {
    id: string;
    appId: string;
    driverId: string;
    appName: string;
    name: string;
    configVersion: number;
    available?: boolean;
    directory?: DirectorySelection;
    remote?: RemoteLocation;
    canUpdate?: boolean;
    canDelete?: boolean;
    environment?: string | null;
    tags?: string | null;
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
export type AppProbe = { apiVersion: Manifest['apiVersion']; token: string; appId: string; version: string; paths: string[] };
export type AppSnapshot = {
    storageProfiles?: StorageChoice[];
    nativeTrust?: boolean;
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
export type AppSession = AppFeatures & {
    standalone?: true;
    backend?: BackendAvailability;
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
export type DirectorySelection = { handle: string; label: string; location?: ObjectLocation };
export type ManagedDirectory = DirectorySelection & {
    appId: string | null;
    organizationId: string | null;
    version: number;
    connections: number;
    available: boolean;
};
export type DirectoryOverview = { directories: ManagedDirectory[]; organizations: { id: string; name: string }[] };
export type DirectoryAssignment = Pick<ManagedDirectory, 'handle' | 'label' | 'organizationId' | 'version'> & { appId: string };
export type SaveConnection = Pick<PluginConnection, 'appId' | 'name' | 'environment' | 'tags'> & { id?: string } & (
        | { metadataOnly: true; id: string; configVersion: number }
        | { handle: string; remote?: RemoteValues; network?: RemoteNetwork }
        | { handle?: never; remote: RemoteDraft }
    );
const extensionId = z.string().regex(/^ext_[a-f0-9-]{36}$/);
const requestId = z.string().min(1).max(128);
export const extensionRequest = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('open'), appId, connectionId: z.string().min(1).max(160), viewId: key }),
    z.strictObject({ action: z.literal('call'), sessionId: extensionId, requestId, call: connectionCall }),
    z.strictObject({ action: z.literal('cancel'), sessionId: extensionId, requestId }),
    z.strictObject({ action: z.literal('close'), sessionId: extensionId }),
]);
export type ExtensionRequest = z.infer<typeof extensionRequest>;
export type CatalogSnapshot = { revision: number; ageMs: number; entries: CatalogEntry[] };
export type CatalogMode = 'cached' | 'auto' | 'refresh';
export const CATALOG_TTL = 15 * 60_000;
export const screenshotRequest = z.strictObject({ appId, sha256: digest, index: z.int().min(0).max(11), url: remoteUrl });
export type ScreenshotRequest = z.infer<typeof screenshotRequest>;

export interface AppsClient {
    openStandalone?(appId: string, viewId: string): Promise<AppSession>;
    saveResultFile?(sessionId: string, input: import('./results.ts').ResultFile): Promise<string | null>;
    revealResultFile?(sessionId: string): Promise<void>;
    backendManage?(appId: string, connectionId: string, input: unknown): Promise<unknown>;
    backendCall?(sessionId: string, requestId: string, call: BackendCall, onEvent?: (event: BackendEvent) => Promise<void>): Promise<unknown>;
    openExtension(connectionId: string, appId: string, viewId: string): Promise<AppSession>;
    connectionCall(sessionId: string, requestId: string, call: ConnectionCall): Promise<unknown>;
    list(): Promise<AppSnapshot>;
    catalog(): Promise<CatalogEntry[]>;
    catalogSnapshot(mode: CatalogMode): Promise<CatalogSnapshot | null>;
    catalogMedia(revision?: number, force?: boolean): Promise<CatalogMedia[]>;
    catalogScreenshot(input: ScreenshotRequest): Promise<string>;
    manage(action: AppAction, appId: string, nativeApproved?: boolean): Promise<void>;
    pickImport?(kind: LocalImportKind): Promise<LocalCandidate | null>;
    approveImport?(token: string, nativeApproved: boolean): Promise<void>;
    cancelImport?(token: string): Promise<void>;
    setNativeTrust?(enabled: boolean): Promise<void>;
    chooseDirectory(): Promise<DirectorySelection | null>;
    testConnection(appId: string, config: string | RemoteDraft, remoteOrId?: RemoteValues | string, network?: RemoteNetwork): Promise<void>;
    saveConnection(input: SaveConnection): Promise<PluginConnection>;
    removeConnection(id: string): Promise<void>;
    open(id: string, viewId?: string): Promise<AppSession>;
    call(sessionId: string, requestId: string, call: DriverCall): Promise<unknown>;
    cancel(sessionId: string, requestId: string): Promise<void>;
    close(sessionId: string): Promise<void>;
    getState(sessionId: string, viewId: string): Promise<ViewState>;
    setState(sessionId: string, viewId: string, state: ViewState): Promise<void>;
    onEvent(callback: (event: AppEvent) => void): () => void;
}
export type DesktopAppsBridge = AppsClient & {
    openStandalone(appId: string, viewId: string): Promise<AppSession>;
    attestSnapshotSource(sessionId: string): Promise<string>;
};
export function isPluginConnection(id?: string | null): boolean {
    return Boolean(id?.startsWith('app_'));
}
export function hasNativeExplorerEntry(manifest: Manifest) {
    return manifest.workspace.views.some(view => view.id === manifest.workspace.defaultView && 'builtin' in view && view.builtin === 'dory.explorer');
}
export function appEntry(organization: string, connection: PluginConnection, installed?: InstalledApp) {
    const base = '/' + encodeURIComponent(organization) + '/' + encodeURIComponent(connection.id);
    if (installed && hasNativeExplorerEntry(installed.manifest)) return base + '/explorer';
    return base + '/apps/' + encodeURIComponent(installed?.manifest.workspace.defaultView ?? 'unavailable');
}

export type DevLive = { connectionId: string; config: AppViewConfig };
export interface DevelopmentRevision {
    revision: number;
    frontendDigest: string;
    backendDigest?: string;
    contractDigest?: string;
    manifestDigest: string;
    driverDigest?: string;
    buildDurationMs?: number;
}
export type DevProject = Partial<DevelopmentRevision> & {
    contract?: import('./contract.ts').BackendContract;
    id: string;
    project: string;
    manifest: Manifest;
    revision: number;
    status: 'pending' | 'ready';
    error?: string;
    live?: DevLive;
    reader: boolean;
};
export type BackendTrace = { requestId: string; method: string; durationMs: number; bytes?: number; summary?: string; kind: 'operation' | 'log' | 'memory' };
export type DevEvent =
    | { type: 'backend'; id: string; sessionId: string; trace: BackendTrace }
    | { type: 'changed' | 'reload' | 'stopped' | 'error'; id: string }
    | { type: 'hot'; diagnostics?: DevelopmentRevision; id: string; update: Record<string, unknown>; revision: number };
export interface DesktopDevBridge extends Pick<AppsClient, 'backendManage' | 'backendCall' | 'getState' | 'setState' | 'call' | 'connectionCall' | 'cancel' | 'close'> {
    list(): Promise<DevProject[]>;
    approve(id: string, revision: number, live?: DevLive): Promise<void>;
    open(id: string, viewId: string): Promise<AppSession>;
    configure(id: string, live: DevLive | null, reader: boolean): Promise<void>;
    stop(id: string): Promise<void>;
    browser(id: string): Promise<void>;
    restartDriver(id: string): Promise<void>;
    storage(sessionId: string): Promise<Record<string, ViewState>>;
    clearStorage(sessionId: string): Promise<void>;
    onEvent(callback: (event: DevEvent) => void): () => void;
}
