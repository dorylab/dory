import { randomUUID } from 'node:crypto';
import { and, count, countDistinct, eq } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import type { ViewState } from '@dory/app-protocol';

import { appConnections, appDirectories, appViewStates, organizations } from '../../schemas';

type Directory = typeof appDirectories.$inferSelect;
type Connection = typeof appConnections.$inferSelect;
type SavedConnection = Omit<Connection, 'id' | 'configVersion'> & { id?: string; configVersion?: number };
const inOrganization = (organizationId: string, id: string) => and(eq(appConnections.organizationId, organizationId), eq(appConnections.id, id));

export class PostgresAppsRepository {
    constructor(private readonly db: PostgresDBClient) {}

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

    async assign({ handle, organizationId, label, appId, version }: Omit<Directory, 'grantId'>) {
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
            if (!current || preserve) return [];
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

    async save({ id, configVersion, ...data }: SavedConnection) {
        return this.db.transaction(async tx => {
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
            if (!id) {
                const [row] = await tx
                    .insert(appConnections)
                    .values({ ...data, id: 'app_' + randomUUID(), configVersion: 1 })
                    .returning();
                return row;
            }
            const [previous] = await tx.select().from(appConnections).where(inOrganization(data.organizationId, id)).for('update');
            if (!previous || previous.configVersion !== configVersion || previous.appId !== data.appId || previous.driverId !== data.driverId) return null;
            if (previous.grantId !== grant.grantId) await tx.delete(appViewStates).where(eq(appViewStates.connectionId, id));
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
