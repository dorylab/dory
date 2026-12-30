import 'server-only';

import { getDBService } from '@dory/database';
import { getKnowledgeConnectorSyncRunner } from './knowledge-connector-sync';
import { notionConfigured } from './notion-credentials';
import { linearConfigured } from './linear-credentials';
import { getDocumentGenerationRunner } from './knowledge-document-generation-worker';
import { wakeProposals } from './knowledge-proposal-worker';
import { runKnowledgeChecks } from './knowledge-schema-checks';
import { startMaintenance, stopMaintenance } from './maintenance';

export function startKnowledgeConnectorWorker() {
    const providers: ('linear' | 'drive' | 'notion')[] = ['drive'];
    if (linearConfigured()) providers.push('linear');
    if (notionConfigured()) providers.push('notion');
    startMaintenance(
        'knowledge',
        async () => {
            const { knowledge } = await getDBService();
            const times = (await Promise.all([knowledge.nextMaintenanceAt(providers), knowledge.writeback.nextMaintenanceAt(), knowledge.schemaChecks.nextAt()])).filter(
                (time): time is number => time !== null,
            );
            return times.length ? Math.min(...times) : null;
        },
        async () => {
            const db = await getDBService();
            getDocumentGenerationRunner(db).wake();
            wakeProposals(db);
            void runKnowledgeChecks(db).catch(() => console.error('[knowledge] Metadata inspection failed.'));
            await db.knowledge.recoverConnectorSyncJobs();
            await db.knowledge.clearExpiredDriveAuthorizations();
            await db.knowledge.githubGrants.clearExpiredPickers();
            for (const provider of providers) await db.knowledge.queueDueConnectors(provider);
            getKnowledgeConnectorSyncRunner(db).wake();
        },
    );
}

export function stopKnowledgeConnectorWorker() {
    stopMaintenance('knowledge');
}
