import { createHash, randomUUID } from 'node:crypto';
import {
    authorizeCall,
    canOpenSessionView,
    checkedRemoteConnection,
    remoteFieldsOf,
    type RemoteNetwork,
    type RemoteValues,
    isRemoteConsolePage,
    type AppSession,
    type AppSnapshot,
    type DirectoryAssignment,
    type DirectoryOverview,
    type PluginConnection,
    type RemoteDraft,
    type RemoteCredentials,
    type RemoteLocation,
    remotePassword,
} from '@getdory/app-protocol';
import type { DriverTarget, AppHost, Scope, ImportActor } from '@dory/app-host/client';
import type { DBService } from '@dory/database';

import type { OrganizationAccess } from '../authz/types';
import { backendSecrets } from './backend-services';
import { abortCalls } from './backend-activity';
import { discoverDirectories, resolveDirectory, teamDirectories } from './directory';
import { appPermissions } from './permissions';
import type { AppRequest } from './requests';

type Repository = DBService['apps'];
type Connection = Awaited<ReturnType<Repository['list']>>[number];
type Directory = Awaited<ReturnType<Repository['directories']>>[number];
export type AppContext = {
    db: Repository;
    host: AppHost;
    scope: Scope;
    admin: boolean;
    localDevelopment?: boolean;
    loginId: string;
    resolveAccess: (organizationId: string, userId: string) => Promise<OrganizationAccess | null>;
};

function requireAccess(condition: unknown, code = 'FORBIDDEN'): asserts condition {
    if (!condition) throw new Error(code);
}

export function importActor(ctx: AppContext, rights: Rights): ImportActor {
    requireAccess(canManageAppCenter(ctx, rights));
    return { ...ctx.scope, loginId: createHash('sha256').update(ctx.loginId).digest('hex') };
}

export async function permissions(ctx: AppContext, organizationId = ctx.scope.organizationId) {
    const access = await ctx.resolveAccess(organizationId, ctx.scope.userId);
    return appPermissions(access?.organizationId === organizationId && access.userId === ctx.scope.userId ? access : null);
}

type Rights = ReturnType<typeof appPermissions>;

function canManageAppCenter(ctx: AppContext, rights: Rights) {
    return ctx.admin || rights.dockerAdmin || (ctx.localDevelopment === true && rights.browse);
}

function describe(row: Connection, directory: Directory | undefined, rights: Rights): PluginConnection {
    const { id, appName, appId, driverId, configVersion, name, environment, tags } = row;
    const canUpdate = rights.canUpdate(id);
    return {
        id,
        appName,
        appId,
        driverId,
        configVersion,
        name,
        environment,
        tags,
        canUpdate,
        canDelete: rights.canDelete(id),
        available: !!row.remote || !!directory,
        ...(row.remote && !('kind' in row.remote) && canUpdate ? { remote: row.remote } : {}),
        ...(directory && canUpdate ? { directory: { handle: directory.handle, label: directory.label } } : {}),
    };
}

function matches(row: Connection, directory?: Directory): directory is Directory {
    return !!directory && row.grantId === directory.grantId && row.handle === directory.handle && row.appId === directory.appId && row.organizationId === directory.organizationId;
}

async function listConnections(ctx: AppContext, organizationId: string, rights: Rights): Promise<PluginConnection[]> {
    if (!rights.read) return [];
    const rows = (await ctx.db.list(organizationId)).filter(row => rights.canRead(row.id));
    if (!rows.length) return [];
    const [directories, mounted] = await Promise.all([ctx.db.directories(organizationId), teamDirectories(organizationId)]);
    const grants = new Map(directories.map(directory => [directory.handle, directory]));
    return rows.map(row => {
        const directory = row.handle ? grants.get(row.handle) : undefined;
        return describe(row, matches(row, directory) && (isRemote(directory.handle) || mounted.has(directory.handle)) ? directory : undefined, rights);
    });
}

async function snapshot(ctx: AppContext, rights: Rights): Promise<AppSnapshot> {
    const { scope, db, host } = ctx;
    const canManageApps = canManageAppCenter(ctx, rights);
    const [apps, connections, impact] = await Promise.all([
        host.list(canManageApps ? scope.userId : undefined),
        listConnections(ctx, scope.organizationId, rights),
        canManageApps ? db.impact() : [],
    ]);
    const { installed, jobs, platform, arch } = apps;
    return {
        installed,
        jobs,
        platform,
        arch,
        connections,
        capabilities: {
            runtime: 'server',
            platform,
            arch,
            directoryMode: 'managed',
            canManageApps,
            canManageDirectories: canManageApps,
            canBindDirectory: rights.bind,
        },
        ...(canManageApps
            ? {
                  nativeTrust: apps.nativeTrust,
                  failures: apps.failures,
                  probe: apps.probe,
                  impact: Object.fromEntries(impact.map(({ appId, ...counts }) => [appId, counts])),
              }
            : {}),
    };
}

async function checkAssignment(ctx: AppContext, input: { organizationId: string | null; handle?: string; version: number }) {
    if (ctx.admin || ctx.localDevelopment) return;
    const { organizationId } = ctx.scope;
    requireAccess(input.organizationId === null || input.organizationId === organizationId);
    if (!input.handle || !input.version) return;
    // The repository compares this version again under lock before writing.
    const current = (await ctx.db.directories()).find(row => row.handle === input.handle);
    requireAccess(current && current.version === input.version && (!current.organizationId || current.organizationId === organizationId));
}

async function overview(ctx: AppContext): Promise<DirectoryOverview> {
    const [mounted, grants, organizations, impact] = await Promise.all([discoverDirectories(), ctx.db.directories(), ctx.db.organizations(), ctx.db.directoryImpact()]);
    const counts = new Map(impact.map(row => [row.grantId, row.connections]));
    const directories: DirectoryOverview['directories'] = grants.map(({ handle, label, appId, organizationId, version, grantId }) => ({
        handle,
        label,
        appId,
        organizationId,
        version,
        connections: counts.get(grantId) ?? 0,
        available: isRemote(handle) || mounted.has(handle),
    }));
    const known = new Set(grants.map(grant => grant.handle));
    for (const { handle, label } of mounted.values()) {
        if (!known.has(handle)) directories.push({ handle, label, appId: null, organizationId: null, version: 0, connections: 0, available: true });
    }
    if (ctx.admin || ctx.localDevelopment) return { directories, organizations };
    const { organizationId } = ctx.scope;
    return {
        directories: directories.filter(row => row.organizationId === organizationId || (!row.organizationId && !isRemote(row.handle))),
        organizations: organizations.filter(org => org.id === organizationId),
    };
}

async function assign(ctx: AppContext, input: DirectoryAssignment) {
    if (input.organizationId !== null) {
        requireAccess(
            (await ctx.db.organizations()).some(org => org.id === input.organizationId),
            'INVALID_REQUEST',
        );
        requireAccess(
            (await ctx.host.list()).installed.some(
                app => app.manifest.id === input.appId && app.manifest.type === 'datasource' && app.manifest.driver.fields[0].kind === 'directory',
            ),
            'APP_MISSING',
        );
        const candidates = await discoverDirectories();
        const profile = candidates.get(input.handle)?.profile;
        requireAccess(!profile || profile.appId === input.appId);
        await resolveDirectory(input.handle, true, candidates);
    } else {
        // An offline grant can still be revoked. Never create rows for guessed handles.
        requireAccess(input.version > 0, 'INVALID_REQUEST');
    }
    const affected = await ctx.db.assign(input);
    requireAccess(affected, 'CONFLICT');
    await Promise.all(affected.map(filter => ctx.host.revoke(filter)));
}

const isRemote = (handle: string) => handle.startsWith('remote:');
const resourceVault = (handle: string, appId: string, org: string) => backendSecrets(process.env.DS_SECRET_KEY, ['app-remote/v1', handle, appId, org]);
async function source(ctx: AppContext, grant: Directory): Promise<DriverTarget> {
    if (!isRemote(grant.handle)) return { directory: await resolveDirectory(grant.handle, true, await teamDirectories(ctx.scope.organizationId)) };
    const org = grant.organizationId;
    requireAccess(org);
    const sealed = await ctx.db.remoteCredential(org, grant.handle, grant.appId, grant.grantId);
    requireAccess(sealed, 'SESSION_CLOSED');
    const saved = JSON.parse(resourceVault(grant.handle, grant.appId, org).decrypt(sealed));
    // Existing assignments encrypted the driver's field map directly.
    return saved.remote && typeof saved.remote === 'object' ? { remote: saved.remote, network: saved.network } : { remote: saved };
}
async function testRemote(ctx: AppContext, appId: string, values: RemoteValues, organizationId: string, network?: RemoteNetwork) {
    const app = (await ctx.host.list()).installed.find(a => a.enabled && a.manifest.id === appId);
    requireAccess(app, 'DRIVER_INCOMPATIBLE');
    const config = checkedRemoteConnection(app.manifest, values, network);
    await ctx.host.test({ organizationId, appId, ...config });
    return config;
}
async function assignRemote(ctx: AppContext, input: Extract<AppRequest, { action: 'assignRemote' }>) {
    const { appId, label, organizationId, version } = input;
    requireAccess(input.handle ? version > 0 : version === 0 && organizationId, 'INVALID_REQUEST');
    const handle = input.handle ?? 'remote:' + randomUUID();
    let credential: string | undefined;
    if (organizationId) {
        requireAccess(input.remote && (await ctx.db.organizations()).some(item => item.id === organizationId), 'INVALID_REQUEST');
        const secrets = resourceVault(handle, appId, organizationId);
        const config = await testRemote(ctx, appId, input.remote, organizationId, input.network);
        credential = secrets.encrypt(JSON.stringify(config.network ? config : config.remote));
    }
    const affected = await ctx.db.assign({ handle, label, organizationId, appId, version }, credential);
    requireAccess(affected, 'CONFLICT');
    await Promise.all(affected.map(filter => ctx.host.revoke(filter)));
}
// A server-wide unclaimed mount must not be visible to arbitrary tenants.
async function directoryOptions(ctx: AppContext, rights: Rights, appId: string) {
    const { organizationId } = ctx.scope;
    const app = (await ctx.host.list()).installed.find(item => item.enabled && item.manifest.id === appId);
    requireAccess(app?.manifest.type === 'datasource' && app.manifest.driver.fields[0].kind === 'directory', 'DRIVER_INCOMPATIBLE');
    const [mounted, grants] = await Promise.all([teamDirectories(organizationId), ctx.db.directories()]);
    const existing = new Map(grants.map(grant => [grant.handle, grant]));
    const allowUnclaimed = canManageAppCenter(ctx, rights) || (await ctx.db.organizations()).length === 1;
    const options = [];
    for (const candidate of mounted.values()) {
        const { handle, label, profile } = candidate;
        if (profile && (profile.appId !== appId || !app.manifest.driver.methods.includes('objectStorage'))) continue;
        const grant = existing.get(handle);
        if (grant ? grant.organizationId !== organizationId || grant.appId !== appId : !candidate.teamScoped && !allowUnclaimed) continue;
        options.push({ handle, label: grant?.label ?? label, location: profile?.location, grant });
    }
    return { mounted, options };
}

async function testResource(ctx: AppContext, rights: Rights, appId: string, handle: string) {
    const { organizationId } = ctx.scope;
    if (isRemote(handle)) {
        const grant = await ctx.db.directory(organizationId, handle);
        requireAccess(grant && grant.appId === appId);
        await ctx.host.test({ organizationId, appId, ...(await source(ctx, grant)) });
        return { grant, newDirectoryLabel: undefined };
    }
    const { mounted, options } = await directoryOptions(ctx, rights, appId);
    const selected = options.find(item => item.handle === handle);
    requireAccess(selected);
    await ctx.host.test({ organizationId, appId, directory: await resolveDirectory(handle, true, mounted) });
    const grant = selected.grant ?? { organizationId, appId, handle, label: selected.label, grantId: randomUUID(), version: 1 };
    return { grant, newDirectoryLabel: selected.grant ? undefined : selected.label };
}

function vault() {
    return backendSecrets(process.env.DS_SECRET_KEY, 'app-driver/secrets/v1');
}

function binding(organizationId: string, appId: string, grant: string, location: RemoteLocation) {
    return JSON.stringify([organizationId, appId, grant, location.endpoint, location.username]);
}

function storeRemote(organizationId: string, appId: string, grant: string, { password, ...remote }: RemoteCredentials) {
    return { remote, remoteSecret: vault().encrypt(JSON.stringify([binding(organizationId, appId, grant, remote), password])) };
}

function readPassword(row: Connection) {
    requireAccess(row.remote && !('kind' in row.remote) && row.remoteSecret, 'CREDENTIALS_UNAVAILABLE');
    const [key, secret] = JSON.parse(vault().decrypt(row.remoteSecret));
    requireAccess(key === binding(row.organizationId, row.appId, row.grantId, row.remote) && typeof secret === 'string', 'CREDENTIALS_UNAVAILABLE');
    return secret;
}

async function testDriverConnection(ctx: AppContext, appId: string, draft: RemoteDraft, previous?: Connection) {
    const { organizationId } = ctx.scope;
    const remote = remotePassword(draft, previous?.remote && !('kind' in previous.remote) ? previous.remote : undefined, previous ? () => readPassword(previous) : undefined);
    await ctx.host.test({ organizationId, appId, directory: remote });
    return remote;
}

async function saveConnection(ctx: AppContext, input: Extract<AppRequest, { action: 'saveConnection' }>['input'], rights: Rights) {
    const {
        scope: { organizationId },
        db,
        host,
    } = ctx;
    const { id, appId, handle, name, environment, tags } = input;
    requireAccess(id ? rights.canUpdate(id) : rights.create);
    const current = id ? await db.get(organizationId, id) : undefined;
    if (id) requireAccess(current && current.appId === appId);
    const { installed } = await host.list();
    const app = installed.find(item => item.manifest.id === appId && item.enabled);
    requireAccess(app?.manifest.type === 'datasource', 'DRIVER_UNAVAILABLE');
    let grant: Directory | undefined;
    let newDirectoryLabel: string | undefined;
    let grantId = current?.grantId ?? randomUUID();
    let remote: Connection['remote'] = null;
    let remoteSecret: string | null = null;
    if (input.metadataOnly) {
        requireAccess(current && current.configVersion === input.configVersion, 'CONFLICT');
        requireAccess(remoteFieldsOf(app.manifest), 'DRIVER_INCOMPATIBLE');
        if (current.handle) {
            grant = await db.directory(organizationId, current.handle);
            requireAccess(matches(current, grant) && isRemote(grant.handle), 'INVALID_DIRECTORY');
        } else {
            requireAccess(current.remote && 'kind' in current.remote && current.remoteSecret, 'CREDENTIALS_UNAVAILABLE');
            remote = current.remote;
            remoteSecret = current.remoteSecret;
        }
    } else if (input.fields) {
        const config = await testRemote(ctx, appId, input.fields, organizationId, input.network);
        // Never overwrite a legacy assignment shared with other connections.
        if (current?.handle) grantId = randomUUID();
        remote = { kind: 'fields' };
        remoteSecret = resourceVault(grantId, appId, organizationId).encrypt(JSON.stringify(config));
    } else if (input.remote) {
        requireAccess(app.manifest.driver.fields[0].kind === 'remote', 'DRIVER_INCOMPATIBLE');
        const credentials = await testDriverConnection(ctx, appId, input.remote, current);
        ({ remote, remoteSecret } = storeRemote(organizationId, appId, grantId, credentials));
    } else {
        requireAccess(handle, 'INVALID_REQUEST');
        ({ grant, newDirectoryLabel } = await testResource(ctx, rights, appId, handle));
        grantId = grant.grantId;
    }
    const refreshed = await permissions(ctx);
    requireAccess(id ? refreshed.canUpdate(id) : refreshed.create);
    const saved = await db.save(
        {
            id,
            configVersion: current?.configVersion,
            appId,
            appName: app.manifest.name,
            driverId: app.manifest.driver.id,
            name,
            environment: environment === undefined ? (current?.environment ?? null) : environment,
            tags: tags === undefined ? (current?.tags ?? null) : tags,
            organizationId,
            handle: grant?.handle ?? null,
            grantId,
            remote,
            remoteSecret,
        },
        newDirectoryLabel,
    );
    requireAccess(saved, 'CONFLICT');
    if (id) await host.revoke({ organizationId, connectionId: id });
    return describe(saved, grant, refreshed);
}

async function ensureAppConnection(ctx: AppContext, rights: Rights, id: string, opening: boolean) {
    requireAccess(rights.canRead(id));
    const row = await ctx.db.get(ctx.scope.organizationId, id);
    requireAccess(row, 'SESSION_CLOSED');
    const grant = row.handle ? await ctx.db.directory(row.organizationId, row.handle) : undefined;
    requireAccess(row.remote || matches(row, grant), 'INVALID_DIRECTORY');
    if (!opening && grant && !isRemote(grant.handle)) await resolveDirectory(grant.handle, false, await teamDirectories(row.organizationId));
    // Bind the native session to one login, even when the next login has
    // the same user and organization. Only this digest crosses into App Host.
    const fingerprint = createHash('sha256')
        .update(JSON.stringify([ctx.loginId, row.grantId, row.configVersion, rights.sqlRead, rights.canWriteSql(row.id)]))
        .digest('hex');
    return { row, grant, connection: describe(row, grant, rights), fingerprint };
}

export async function active(ctx: AppContext, rights: Rights, sessionId: string) {
    const { host, scope } = ctx;
    const session = await host.session(scope, sessionId);
    try {
        const { row, fingerprint } = await ensureAppConnection(ctx, rights, session.connection.id, false);
        requireAccess(session.fingerprint === fingerprint, 'SESSION_CLOSED');
        return { session, row };
    } catch (error) {
        await host.close(scope, sessionId).catch(() => {});
        throw error;
    }
}

export async function handleAppRequest(ctx: AppContext, input: AppRequest): Promise<unknown> {
    const { admin, db, host, scope } = ctx;
    const { organizationId, userId } = scope;
    const rights = await permissions(ctx);
    if ('sessionId' in input) {
        const { sessionId } = input;
        const { session, row } = await active(ctx, rights, sessionId);
        switch (input.action) {
            case 'close':
                return host.close(scope, sessionId);
            case 'cancel':
                return host.cancel(scope, sessionId, input.requestId);
            case 'call': {
                const result = await host.call(scope, sessionId, input.requestId, authorizeCall(session, input.call, isRemoteConsolePage(session, session.page)));
                // A grant or role may have been revoked while waiting for a native operation.
                await active(ctx, await permissions(ctx), sessionId);
                return result;
            }
            case 'getState':
            case 'setState': {
                requireAccess(session.manifest.workspace.views.some(view => view.id === input.viewId && canOpenSessionView(view, session)));
                const state = await db.state(row, userId, input.viewId, input.action === 'setState' ? input.state : undefined);
                requireAccess(state, 'SESSION_CLOSED');
                return input.action === 'getState' ? state : undefined;
            }
        }
    }
    if (input.action === 'preview') {
        const targetRights = await permissions(ctx, input.organizationId);
        requireAccess(targetRights.read);
        const connections = await listConnections(ctx, input.organizationId, targetRights);
        const { installed } = await host.list();
        return connections.flatMap(({ id, name, appId, driverId, available }) => {
            const app = installed.find(item => item.enabled && item.manifest.id === appId && item.manifest.type === 'datasource' && item.manifest.driver.id === driverId);
            return available && app ? [{ id, name, driverId, icon: app.icon, viewId: app.manifest.workspace.defaultView }] : [];
        });
    }
    requireAccess(rights.browse || admin);
    switch (input.action) {
        case 'list': {
            if (!('appId' in input)) return snapshot(ctx, rights);
            requireAccess(rights.bind);
            const { options } = await directoryOptions(ctx, rights, input.appId);
            return options.map(({ handle, label, location }) => ({ handle, label, location }));
        }
        case 'assignRemote':
            requireAccess(canManageAppCenter(ctx, rights));
            await checkAssignment(ctx, input);
            return assignRemote(ctx, input);
        case 'testRemote':
            requireAccess(canManageAppCenter(ctx, rights));
            await testRemote(ctx, input.appId, input.remote, organizationId, input.network);
            return;
        case 'admin':
            requireAccess(canManageAppCenter(ctx, rights));
            return overview(ctx);
        case 'assign':
            requireAccess(canManageAppCenter(ctx, rights));
            await checkAssignment(ctx, input);
            return assign(ctx, input);
        case 'catalog':
            return host.catalog();
        case 'catalogSnapshot':
            return host.catalogSnapshot(input.mode);
        case 'catalogScreenshot':
            return host.catalogScreenshot(input.input);
        case 'catalogMedia':
            return host.catalogMedia(input.revision, input.force);
        case 'probe':
            requireAccess(canManageAppCenter(ctx, rights));
            return host.probe(userId, input.token, input.success);
        case 'startImport':
            return host.startImport(input.kind, importActor(ctx, rights));
        case 'prepareImport':
            return host.prepareImport(input.token, importActor(ctx, rights));
        case 'approveImport':
            return host.approveImport(input.token, input.nativeApproved, importActor(ctx, rights));
        case 'cancelImport':
            return host.cancelImport(input.token, importActor(ctx, rights));
        case 'setNativeTrust': {
            requireAccess(canManageAppCenter(ctx, rights));
            const snapshot = input.enabled ? null : await host.list();
            await host.setNativeTrust(input.enabled);
            for (const app of snapshot?.installed ?? []) {
                if (app.source === 'local' && app.manifest.type === 'datasource') abortCalls(app.manifest.id);
            }
            return;
        }
        case 'testConnection':
            requireAccess(rights.bind);
            if (input.fields) {
                await testRemote(ctx, input.appId, input.fields, organizationId, input.network);
            } else if (typeof input.handle === 'string') {
                await testResource(ctx, rights, input.appId, input.handle);
            } else {
                requireAccess(input.handle, 'INVALID_REQUEST');
                if (input.id) requireAccess(rights.canUpdate(input.id));
                else requireAccess(rights.create);
                const previous = input.id ? await db.get(organizationId, input.id) : undefined;
                if (input.id) requireAccess(previous?.appId === input.appId);
                await testDriverConnection(ctx, input.appId, input.handle, previous);
            }
            return;
        case 'saveConnection':
            return saveConnection(ctx, input.input, rights);
        case 'removeConnection': {
            requireAccess(rights.canDelete(input.id));
            const row = await db.get(organizationId, input.id);
            requireAccess(row && (await db.remove(organizationId, input.id, row.configVersion)), 'CONFLICT');
            return host.revoke({ organizationId, connectionId: input.id });
        }
        case 'open': {
            const { row, connection, grant, fingerprint } = await ensureAppConnection(ctx, rights, input.id, true);
            let target: DriverTarget;
            if (row.remote && 'kind' in row.remote) {
                requireAccess(row.remoteSecret, 'CREDENTIALS_UNAVAILABLE');
                const config = JSON.parse(resourceVault(row.grantId, row.appId, organizationId).decrypt(row.remoteSecret));
                target = { remote: config.remote, network: config.network };
            } else {
                target = row.remote ? { directory: { ...row.remote, password: readPassword(row) } } : await source(ctx, grant!);
            }
            const opened = await host.open({ ...scope, connection, ...target, fingerprint, sqlRead: rights.sqlRead, sqlWrite: rights.canWriteSql(input.id), page: input.viewId });
            await active(ctx, await permissions(ctx), opened.sessionId);
            const { sessionId, manifest, icon, origin, capabilities, methods } = opened;
            return { sessionId, manifest, icon, origin, capabilities, methods, connection } satisfies AppSession;
        }
        default:
            requireAccess(canManageAppCenter(ctx, rights));
            await host.manage(input.action, input.appId, userId, input.action === 'rollback' ? input.nativeApproved : undefined);
            if (input.action === 'uninstall' || input.action === 'disable') abortCalls(input.appId);
            if (input.action === 'uninstall') await db.backend.uninstall(input.appId);
            return;
    }
}
