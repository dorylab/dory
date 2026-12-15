export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
        const { startKnowledgeConnectorWorker } = await import('./lib/server/knowledge-connector-worker');
        startKnowledgeConnectorWorker();
        const { isServerAppsEnabled } = await import('@dory/shared/runtime');
        if (isServerAppsEnabled()) {
            const { getAppHost } = await import('./lib/server/apps/host');
            await getAppHost().catch(() => console.error('[app-host] Server apps unavailable'));
        }
    }
}

export async function unregister() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { stopKnowledgeConnectorWorker } = await import('./lib/server/knowledge-connector-worker');
        stopKnowledgeConnectorWorker();
        const { stopAppHost } = await import('./lib/server/apps/host');
        stopAppHost();
    }
}
