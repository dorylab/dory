export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
        if (process.env.LANGFUSE_PUBLIC_KEY?.trim() && process.env.LANGFUSE_SECRET_KEY?.trim()) {
            try {
                const [{ registerTelemetry }, { LangfuseSpanProcessor }, { LangfuseVercelAiSdkIntegration }] = await Promise.all([
                    import('ai'),
                    import('@langfuse/otel'),
                    import('@langfuse/vercel-ai-sdk'),
                ]);
                const processor = new LangfuseSpanProcessor({
                    baseUrl: process.env.LANGFUSE_BASE_URL?.trim() || 'https://us.cloud.langfuse.com',
                    environment:
                        process.env.LANGFUSE_TRACING_ENVIRONMENT?.trim() ||
                        (process.env.VERCEL_ENV === 'preview' ? 'preview' : process.env.NODE_ENV === 'production' ? 'production' : 'development'),
                });
                if (process.env.VERCEL) {
                    const { registerOTel } = await import('@vercel/otel');
                    registerOTel({ serviceName: 'dory', spanProcessors: [processor], instrumentations: [] });
                } else {
                    const { NodeSDK } = await import('@opentelemetry/sdk-node');
                    new NodeSDK({ spanProcessors: [processor] }).start();
                }
                registerTelemetry(new LangfuseVercelAiSdkIntegration());
            } catch (error) {
                console.error('[langfuse] Tracing initialization failed', error);
            }
        }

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
