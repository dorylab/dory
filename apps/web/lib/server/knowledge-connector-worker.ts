import 'server-only';

import { getDBService } from '@dory/database';
import { getKnowledgeConnectorSyncRunner } from './knowledge-connector-sync';
import { notionConfigured } from './notion-credentials';
import { linearConfigured } from './linear-credentials';
import { getDocumentGenerationRunner } from './knowledge-document-generation-worker';
import { startMaintenance, stopMaintenance } from './maintenance';

export function startKnowledgeConnectorWorker() {
    const providers: ('linear' | 'drive' | 'notion')[] = ['drive'];
    if (linearConfigured()) providers.push('linear');
    if (notionConfigured()) providers.push('notion');
    startMaintenance(
        'knowledge',
        async () => (await getDBService()).knowledge.nextMaintenanceAt(providers),
        async () => {
            const db = await getDBService();
            getDocumentGenerationRunner(db).wake();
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
