import { sql } from 'drizzle-orm';
import fs from 'node:fs/promises';
import path from 'node:path';
import migrations from './migrations.json';
import { getPgliteClient, resetPgliteClient, resolvePgliteDataDir } from '../postgres/client/pglite';
import { runPgliteMigrations } from './run-migrations';
import { translateDatabase } from '../i18n';
import { exportWorkspaceRecoverySnapshot, importWorkspaceRecoverySnapshot, repairMissingFileConnectionPathsFromArchives } from './workspace-recovery';

function createArchiveSuffix(date = new Date()) {
    const pad = (value: number) => String(value).padStart(2, '0');
    return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate()), '-', pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('');
}

async function archivePgliteDataDir(dataDir: string) {
    const archivedDataDir = path.join(/* turbopackIgnore: true */ path.dirname(dataDir), `${path.basename(dataDir)}.broken-${createArchiveSuffix()}`);

    await fs.rename(dataDir, archivedDataDir);
    console.warn('[PGlite migrate] Archived broken data directory', {
        from: dataDir,
        to: archivedDataDir,
    });

    return archivedDataDir;
}

export async function migratePgliteDB() {
    const dataDir = await resolvePgliteDataDir();

    const db = await getPgliteClient();

    try {
        await runPgliteMigrations(db);
    } catch (err) {
        // A recovery snapshot cannot preserve memberships, memory history and write approvals
        // or finish purging usage traces. Keep the original DB for a retry.
        const protectedMigrations = migrations.filter(m =>
            m.sql.some(statement =>
                /CREATE TABLE (saved_query_collections|knowledge_source_versions|knowledge_memories|knowledge_learning_candidates)\b|CREATE FUNCTION dory_ai_trace_privacy\b|ADD COLUMN "approval_only_request_id"/.test(
                    statement,
                ),
            ),
        );
        const failedQuery = err instanceof Error && 'query' in err ? err.query : null;
        if (typeof failedQuery === 'string' && protectedMigrations.some(m => m.sql.some(statement => statement.trim() === failedQuery.trim()))) throw err;
        // Preserve recovery for empty workspaces. If the database is unreadable
        // we cannot establish that a partial snapshot would be safe.
        for (const name of ['knowledge_memories', 'knowledge_object_memories', 'knowledge_learning_candidates']) {
            const table = await db.execute(sql`SELECT to_regclass(${name}) AS name`).catch(() => null);
            if (!table) throw err;
            if (table.rows[0]?.name) {
                const document = await db.execute(sql`SELECT 1 FROM ${sql.identifier(name)} LIMIT 1`).catch(() => null);
                if (document?.rows.length !== 0) throw err;
            }
        }
        console.warn(translateDatabase('Database.Errors.PgliteMigrationFailed'), {
            error: err,
            message: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
            cause: err instanceof Error && 'cause' in err ? (err as Error & { cause?: unknown }).cause : undefined,
        });

        // The PGlite WASM instance may be in a crashed state (e.g. RuntimeError: Aborted),
        // so closing it can also throw — catch and proceed with recovery regardless.
        try {
            await resetPgliteClient();
        } catch (resetError) {
            console.warn('[PGlite migrate] Failed to close crashed PGlite instance, proceeding with recovery', resetError);
        }

        const archivedDataDir = await archivePgliteDataDir(dataDir);
        const snapshotPath = `${archivedDataDir}.workspace-recovery.json`;

        let recoverySnapshot: Awaited<ReturnType<typeof exportWorkspaceRecoverySnapshot>> | null = null;

        try {
            recoverySnapshot = await exportWorkspaceRecoverySnapshot(archivedDataDir, snapshotPath);
        } catch (recoveryError) {
            console.warn('[PGlite migrate] Workspace recovery export failed', {
                archivedDataDir,
                snapshotPath,
                recoveryError,
            });
        }

        const freshDb = await getPgliteClient();
        await runPgliteMigrations(freshDb);

        if (recoverySnapshot) {
            try {
                await importWorkspaceRecoverySnapshot(freshDb, recoverySnapshot);
                await repairMissingFileConnectionPathsFromArchives(dataDir, freshDb);
            } catch (recoveryError) {
                console.warn('[PGlite migrate] Workspace recovery import failed', {
                    snapshotPath,
                    recoveryError,
                });
            }
        }

        return;
    }

    await repairMissingFileConnectionPathsFromArchives(dataDir, db);
}
