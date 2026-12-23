import { randomUUID } from 'node:crypto';
import { sql, and, count, countDistinct, eq } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import type { ViewState, ConnectionAppView } from '@getdory/app-protocol';

import { AppBackendRepository } from './backend';
import { appRemoteSources, appConnections, appDirectories, appViewStates, organizations, connectionAppViews as views, connectionAppViewStates as states } from '../../schemas';

type Directory = typeof appDirectories.$inferSelect;
type Connection = typeof appConnections.$inferSelect;
type SavedConnection = Omit<Connection, 'id' | 'configVersion' | 'remote' | 'remoteSecret' | 'tags'> &
    Partial<Pick<Connection, 'remote' | 'remoteSecret' | 'tags'>> & { id?: string; configVersion?: number };
const inOrganization = (organizationId: string, id: string) => and(eq(appConnections.organizationId, organizationId), eq(appConnections.id, id));

type AppScope = { organizationId: string; connectionId: string; appId: string };
const scoped = (table: typeof views | typeof states, scope: AppScope) =>
    and(eq(table.organizationId, scope.organizationId), eq(table.connectionId, scope.connectionId), eq(table.appId, scope.appId));
const publicView = { id: views.id, name: views.name, version: views.version, config: views.config };
export class PostgresAppsRepository {
    readonly backend: AppBackendRepository;
    constructor(private readonly db: PostgresDBClient) {
        this.backend = new AppBackendRepository(db);
    }

    listViews(scope: AppScope) {
        return this.db.select(publicView).from(views).where(scoped(views, scope)).orderBy(views.name);
    }
    async view(scope: AppScope, id: string) {
        const [view] = await this.db
            .select(publicView)
            .from(views)
            .where(and(scoped(views, scope), eq(views.id, id)));
        return view;
    }
    async createView(scope: AppScope, userId: string, input: Pick<ConnectionAppView, 'name' | 'config'>) {
        const [row] = await this.db
            .insert(views)
            .values({ ...scope, id: randomUUID(), name: input.name, config: input.config, version: 1, createdBy: userId })
            .onConflictDoNothing()
            .returning(publicView);
        return row;
    }
    async updateView(scope: AppScope, { id, version, name, config }: ConnectionAppView) {
        const [row] = await this.db
            .update(views)
            .set({ version: version + 1, name, config })
            .where(and(scoped(views, scope), eq(views.id, id), eq(views.version, version)))
            .returning(publicView);
        return row;
    }
    removeView(scope: AppScope, { id, version }: Pick<ConnectionAppView, 'id' | 'version'>) {
        return this.db.transaction(async tx => {
            const [row] = await tx
                .delete(views)
                .where(and(scoped(views, scope), eq(views.id, id), eq(views.version, version)))
                .returning({ id: views.id });
            if (!row) return false;
            await tx.delete(states).where(and(scoped(states, scope), eq(states.viewId, id)));
            return true;
        });
    }
    async viewState(scope: AppScope, userId: string, viewId: string) {
        const [row] = await this.db
            .select({ state: states.state })
            .from(states)
            .where(and(scoped(states, scope), eq(states.userId, userId), eq(states.viewId, viewId)));
        return row?.state ?? {};
    }
    async saveViewState(scope: AppScope, userId: string, viewId: string, state: ViewState) {
        await this.db.transaction(async tx => {
            if (!viewId.startsWith('menu:')) {
                const [row] = await tx
                    .select({ id: views.id })
                    .from(views)
                    .where(and(scoped(views, scope), eq(views.id, viewId)))
                    .for('share');
                if (!row) throw new Error('CONFLICT');
            }
            await tx
                .insert(states)
                .values({ ...scope, userId, viewId, state })
                .onConflictDoUpdate({
                    target: [states.organizationId, states.connectionId, states.appId, states.userId, states.viewId],
                    set: { state },
                });
        });
    }
    organizations() {
        return this.db.select({ id: organizations.id, name: organizations.name }).from(organizations).orderBy(organizations.name);
    }

    directories(organizationId?: string) {
        return this.db
            .select()
            .from(appDirectories)
            .where(organizationId === undefined ? undefined : eq(appDirectories.organizationId, organizationId));
    }

    async directory(organizationId: string, handle: string) {
        const [row] = await this.db
            .select()
            .from(appDirectories)
            .where(and(eq(appDirectories.organizationId, organizationId), eq(appDirectories.handle, handle)));
        return row;
    }

    async remoteCredential(organizationId: string, handle: string, appId: string, grantId: string) {
        const [row] = await this.db
            .select({ credential: appRemoteSources.credential })
            .from(appRemoteSources)
            .innerJoin(appDirectories, eq(appDirectories.handle, appRemoteSources.handle))
            .where(and(eq(appDirectories.handle, handle), eq(appDirectories.appId, appId), eq(appDirectories.organizationId, organizationId), eq(appDirectories.grantId, grantId)));
        return row?.credential;
    }

    async assign({ handle, organizationId, label, appId, version }: Omit<Directory, 'grantId'>, credential?: string) {
        if (handle.startsWith('remote:') && !!organizationId !== !!credential) throw Error('INVALID_REQUEST');
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(appDirectories).where(eq(appDirectories.handle, handle)).for('update');
            if ((current?.version ?? 0) !== version) return null;
            const preserve = current && current.appId === appId && current.organizationId === organizationId;
            const entry = { handle, organizationId, label, appId, version: version + 1, grantId: preserve ? current.grantId : randomUUID() };
            if (current) {
                await tx.update(appDirectories).set(entry).where(eq(appDirectories.handle, handle));
            } else {
                const [created] = await tx.insert(appDirectories).values(entry).onConflictDoNothing().returning();
                if (!created) return null;
            }
            if (handle.startsWith('remote:')) {
                if (current && current.appId !== appId) throw Error('FORBIDDEN');
                if (credential) await tx.insert(appRemoteSources).values({ handle, credential }).onConflictDoUpdate({ target: appRemoteSources.handle, set: { credential } });
                else await tx.delete(appRemoteSources).where(eq(appRemoteSources.handle, handle));
                if (preserve)
                    await tx
                        .update(appConnections)
                        .set({ configVersion: sql`${appConnections.configVersion}+1` })
                        .where(and(eq(appConnections.handle, handle), eq(appConnections.grantId, current.grantId)));
            }
            if (!current || (preserve && !credential)) return [];
            return tx
                .select({ connectionId: appConnections.id, organizationId: appConnections.organizationId })
                .from(appConnections)
                .where(and(eq(appConnections.handle, handle), eq(appConnections.grantId, current.grantId)));
        });
    }

    impact() {
        return this.db
            .select({ appId: appConnections.appId, organizations: countDistinct(appConnections.organizationId), connections: count() })
            .from(appConnections)
            .groupBy(appConnections.appId);
    }

    directoryImpact() {
        return this.db.select({ grantId: appConnections.grantId, connections: count() }).from(appConnections).groupBy(appConnections.grantId);
    }

    list(organizationId: string) {
        return this.db.select().from(appConnections).where(eq(appConnections.organizationId, organizationId)).orderBy(appConnections.name);
    }

    async get(organizationId: string, id: string) {
        const [row] = await this.db.select().from(appConnections).where(inOrganization(organizationId, id));
        return row;
    }

    async save({ id, configVersion, ...data }: SavedConnection, newDirectoryLabel?: string) {
        return this.db.transaction(async tx => {
            // Claim a newly discovered mount and persist its first connection atomically.
            if (newDirectoryLabel !== undefined) {
                if (!data.handle || !/^[a-f0-9]{64}$/.test(data.handle)) throw new Error('INVALID_DIRECTORY');
                const [created] = await tx
                    .insert(appDirectories)
                    .values({
                        handle: data.handle,
                        label: newDirectoryLabel,
                        appId: data.appId,
                        organizationId: data.organizationId,
                        grantId: data.grantId,
                        version: 1,
                    })
                    .onConflictDoNothing()
                    .returning();
                if (!created) return null;
            } else if (data.handle !== null) {
                const [grant] = await tx
                    .select()
                    .from(appDirectories)
                    .where(
                        and(
                            eq(appDirectories.handle, data.handle),
                            eq(appDirectories.appId, data.appId),
                            eq(appDirectories.organizationId, data.organizationId),
                            eq(appDirectories.grantId, data.grantId),
                        ),
                    )
                    .for('share');
                if (!grant) return null;
            } else if (!data.remote || !data.remoteSecret) return null;
            if (!id) {
                const [row] = await tx
                    .insert(appConnections)
                    .values({ ...data, id: 'app_' + randomUUID(), configVersion: 1 })
                    .returning();
                return row;
            }
            const [previous] = await tx.select().from(appConnections).where(inOrganization(data.organizationId, id)).for('update');
            if (!previous || previous.configVersion !== configVersion || previous.appId !== data.appId || previous.driverId !== data.driverId) {
                if (newDirectoryLabel !== undefined) throw new Error('CONFLICT');
                return null;
            }
            if (previous.grantId !== data.grantId) await tx.delete(appViewStates).where(eq(appViewStates.connectionId, id));
            const [row] = await tx
                .update(appConnections)
                .set({ ...data, configVersion: previous.configVersion + 1 })
                .where(inOrganization(data.organizationId, id))
                .returning();
            return row;
        });
    }

    async remove(organizationId: string, id: string, configVersion: number) {
        const [row] = await this.db
            .delete(appConnections)
            .where(and(inOrganization(organizationId, id), eq(appConnections.configVersion, configVersion)))
            .returning();
        return Boolean(row);
    }

    async state(connection: Connection, userId: string, viewId: string, state?: ViewState) {
        const { id, organizationId, configVersion } = connection;
        return this.db.transaction(async tx => {
            const [current] = await tx
                .select({ id: appConnections.id })
                .from(appConnections)
                .where(and(inOrganization(organizationId, id), eq(appConnections.configVersion, configVersion)))
                .for('share');
            if (!current) return null;
            const { connectionId, userId: owner, viewId: view } = appViewStates;
            if (state !== undefined) {
                await tx
                    .insert(appViewStates)
                    .values({ connectionId: id, userId, viewId, state })
                    .onConflictDoUpdate({ target: [connectionId, owner, view], set: { state } });
                return state;
            }
            const [row] = await tx
                .select({ state: appViewStates.state })
                .from(appViewStates)
                .where(and(eq(connectionId, id), eq(owner, userId), eq(view, viewId)));
            return row?.state ?? {};
        });
    }
}
