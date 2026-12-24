export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
        const { startKnowledgeConnectorWorker } = await import('./lib/server/knowledge-connector-worker');
        startKnowledgeConnectorWorker();
        const { getDBService } = await import('@dory/database');
        const { startMaintenance } = await import('./lib/server/maintenance');
        startMaintenance(
            'imports',
            async () => (await getDBService()).importRuns.nextMaintenanceAt(),
            async () => {
                const { maintainImports } = await import('./lib/server/imports/service');
                await maintainImports(await getDBService());
            },
        );
        const { isServerAppsEnabled, isMacWebDevelopment } = await import('@dory/shared/runtime');
        if (isServerAppsEnabled()) {
            if (isMacWebDevelopment()) {
                const { trackAppPeer } = await import('./lib/server/apps/local-request');
                trackAppPeer();
            }
            const { getAppHost } = await import('./lib/server/apps/host');
            await getAppHost().catch(() => console.error('[app-host] Server apps unavailable'));
        }
    }
}

export async function unregister() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { stopKnowledgeConnectorWorker } = await import('./lib/server/knowledge-connector-worker');
        stopKnowledgeConnectorWorker();
        const { stopMaintenance } = await import('./lib/server/maintenance');
        stopMaintenance('imports');
        const { stopAppHost } = await import('./lib/server/apps/host');
        stopAppHost();
    }
}
