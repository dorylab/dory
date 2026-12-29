import type { DBService } from '@dory/database';
import { readDesktopAuthSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { KnowledgeInspectionStatus, KnowledgeTableObservation } from '@dory/shared/types/knowledge-document-draft';

import { assertSchemaIdentity, openKnowledgeCatalog, schemaAccess, type SchemaScope } from './knowledge-metadata';
import { compareEvidence, compareKnowledgeTable, tableKey, updateSchemaMarkdown, updatedEvidence } from './knowledge-schema-diff';
import { refreshMaintenance } from './maintenance';

const staleBefore = () => new Date(Date.now() - 60 * 60_000);
const maxTables = 64;

export async function inspectKnowledgeSchema(db: DBService, scope: SchemaScope, mode: 'auto' | 'manual' | 'scheduled', abort?: AbortSignal) {
    if (mode !== 'scheduled') await schemaAccess(db, scope, true);
    const store = db.knowledge.schemaChecks;
    const lease = await store.claim(scope, mode === 'auto' ? { before: staleBefore() } : mode === 'scheduled' ? { scheduledBy: scope.userId } : {});
    if (!lease) return;
    const signal = AbortSignal.any([AbortSignal.timeout(90000), ...(abort ? [abort] : [])]);
    const checkActiveWorkspace = () => {
        signal.throwIfAborted();
        if (mode !== 'scheduled' || !isDesktopRuntime()) return;
        const snapshot = readDesktopAuthSnapshot();
        if (snapshot?.user.id !== scope.userId || (snapshot.localWorkspace?.id ?? snapshot.activeOrganizationId) !== scope.organizationId)
            throw new DatabaseError('Desktop workspace unavailable.', 403);
    };
    try {
        checkActiveWorkspace();
        const catalog = await openKnowledgeCatalog(db, scope, { write: true, signal });
        const docs = await store.documents(scope);
        const desired = new Map<string, Set<string>>();
        for (const { evidence } of docs) {
            if (!evidence || evidence.connectionId !== scope.connectionId) continue;
            const names = desired.get(evidence.database) ?? new Set<string>();
            for (const table of evidence.tables) names.add(table.name);
            desired.set(evidence.database, names);
        }
        // Until tables are selected for a document, take a bounded baseline from the first visible catalog.
        if (!desired.size) {
            const databases = await catalog.databases();
            desired.set(databases[0]?.value ?? '', new Set());
        }
        const current: KnowledgeTableObservation[] = [];
        let partial = false;
        let remaining = maxTables;
        for (const [database, names] of desired) {
            checkActiveWorkspace();
            if (!remaining) {
                partial = true;
                break;
            }
            const tables = await catalog.tables(database);
            const targets = names.size ? [...names] : tables.names;
            if (targets.length > remaining) partial = true;
            for (const name of targets.slice(0, remaining)) {
                checkActiveWorkspace();
                remaining--;
                const facts = await tables.describe(name).catch(() => null);
                if (!facts?.schema) {
                    partial = true;
                    continue;
                }
                if (facts.schema.coverage !== 'complete' || facts.schema.origin !== 'declared') partial = true;
                current.push({ name, database, schema: facts.schema });
            }
        }
        if (!current.length || JSON.stringify(current).length > 2_000_000) throw new Error('Incomplete metadata.');
        checkActiveWorkspace();
        await assertSchemaIdentity(db, scope, current, true, signal);
        checkActiveWorkspace();
        const previous = lease.previous?.baseline;
        await store.finish(scope, lease.token, { current, partial, baseline: previous?.length ? previous : current }, scope.userId);
    } catch (error) {
        const denied = error instanceof DatabaseError && error.code === 403;
        // A closed Desktop window or a different active profile can temporarily suspend the private channel.
        await store.finish(scope, lease.token, denied && !isDesktopRuntime() && lease.scheduledBy === scope.userId ? 'paused' : 'unavailable', scope.userId);
    } finally {
        refreshMaintenance('knowledge');
    }
}

export async function checkWorkKnowledge(db: DBService, owner: Omit<SchemaScope, 'knowledgeModelId'>) {
    const rows = await db.knowledge.schemaChecks.stale(owner.organizationId, owner.connectionId, staleBefore());
    for (const row of rows) {
        const scope = { ...owner, knowledgeModelId: row.knowledgeModelId };
        await inspectKnowledgeSchema(db, scope, 'auto').catch(() => {});
    }
}

export async function runKnowledgeChecks(db: DBService) {
    const due = await db.knowledge.schemaChecks.due();
    for (const row of due) if (row.userId) await inspectKnowledgeSchema(db, { ...row, userId: row.userId }, 'scheduled');
}

export async function knowledgeInspection(db: DBService, scope: SchemaScope): Promise<KnowledgeInspectionStatus> {
    await schemaAccess(db, scope, true);
    const store = db.knowledge.schemaChecks;
    const row = await store.read(scope);
    const inspection = row.schemaInspection;
    const changes: KnowledgeInspectionStatus['changes'] = [];
    // Never serve a previous user's field-level cache to a narrower grant or a replacement connection.
    const accessible =
        inspection &&
        !row.schemaFailure &&
        (await assertSchemaIdentity(db, scope, inspection.current).then(
            () => true,
            () => false,
        ));
    if (inspection && accessible) {
        const docs = await store.documents(scope);
        for (const doc of docs) {
            if (!doc.evidence || doc.evidence.connectionId !== scope.connectionId) continue;
            const fields = compareEvidence(doc.evidence, inspection);
            if (fields.length) changes.push({ sourceId: doc.id, fileName: doc.fileName, fields });
        }
        if (!docs.length) {
            const observed = new Map(inspection.current.map(t => [tableKey(t.database, t.name), t.schema]));
            const fields = inspection.baseline.flatMap(t => compareKnowledgeTable(t.database, t, observed.get(tableKey(t.database, t.name))));
            if (fields.length) changes.push({ sourceId: null, fileName: null, fields });
        }
    }
    return {
        connectionId: scope.connectionId,
        daily: !!row.schemaScheduleUserId,
        checkedAt: row.schemaCheckedAt?.toISOString() ?? null,
        state:
            row.schemaLeaseExpiresAt && row.schemaLeaseExpiresAt.getTime() > Date.now()
                ? 'checking'
                : (row.schemaFailure ?? (!accessible ? 'unavailable' : inspection?.partial ? 'partial' : 'ready')),
        changes,
    };
}

export async function schemaPreview(db: DBService, scope: SchemaScope, sourceId: string) {
    await schemaAccess(db, scope, true);
    const store = db.knowledge.schemaChecks;
    const row = await store.read(scope);
    const inspection = row.schemaInspection;
    const doc = (await store.documents(scope)).find(doc => doc.id === sourceId);
    const evidence = doc?.evidence;
    if (!evidence || evidence.connectionId !== scope.connectionId || !inspection || row.schemaFailure || row.schemaLeaseToken || !row.schemaCheckedAt)
        throw new DatabaseError('Check the schema again.', 409);
    await assertSchemaIdentity(db, scope, inspection.current);
    const fields = compareEvidence(evidence, inspection);
    if (!fields.some(f => f.kind !== 'unknown')) throw new DatabaseError('No verified changes.', 409);
    const source = await db.knowledge.getKnowledgeSource({ ...scope, id: sourceId });
    if (source.connectionId !== scope.connectionId || source.currentRevision !== doc.revision) throw new DatabaseError('Document changed.', 409);
    return {
        checkedAt: row.schemaCheckedAt,
        expectedRevision: source.currentRevision ?? 1,
        contentText: updateSchemaMarkdown(source.contentText, fields),
        evidence: updatedEvidence(evidence, inspection.current),
    };
}
