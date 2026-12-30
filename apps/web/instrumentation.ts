export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
        const { startKnowledgeConnectorWorker } = await import('./lib/server/knowledge-connector-worker');
        startKnowledgeConnectorWorker();
        const { getDBService } = await import('@dory/database');
        const { startMaintenance } = await import('./lib/server/maintenance');
        const { reportJobMode } = await import('./lib/server/work-report-rollout');
        if (reportJobMode() !== 'none') {
            startMaintenance(
                'reports',
                async () => Date.now(),
                async () => {
                    const db = await getDBService();
                    const mode = reportJobMode();
                    if (mode === 'none' || !(await db.reportAutomation.hasDue(new Date(), mode))) return;
                    const { processSchedules } = await import('./lib/server/report-automation/worker');
                    await processSchedules(db);
                },
            );
        }
        startMaintenance(
            'imports',
            async () => (await getDBService()).importRuns.nextMaintenanceAt(),
            async () => {
                const { maintainImports } = await import('./lib/server/imports/service');
                await maintainImports(await getDBService());
            },
        );
        const { isServerAppsEnabled, isMacWebDevelopment, getRuntimeForServer } = await import('@dory/shared/runtime');
        let nextExpiry = Date.now();
        startMaintenance(
            'shareExpiry',
            async () => nextExpiry,
            async () => {
                const more = await (await getDBService()).reportShares.cleanupExpired();
                nextExpiry = Date.now() + (more ? 15_000 : 3600_000);
            },
        );
        // Retire previously issued links even when publishing and automation are disabled.
        if (getRuntimeForServer() === 'desktop') {
            startMaintenance(
                'shareRevocations',
                async () => (await getDBService()).reportShares.devices.nextRevocationAt(),
                async () => {
                    const { retryShareRevocations } = await import('./lib/server/report-sharing/worker');
                    await retryShareRevocations((await getDBService()).reportShares.devices);
                },
            );
        }
        if (['web', 'docker'].includes(getRuntimeForServer() ?? 'web')) {
            let nextSweep = Date.now();
            startMaintenance(
                'uploads',
                async () => nextSweep,
                async () => {
                    const { cleanUploads } = await import('./lib/local-files/upload-cleanup');
                    await cleanUploads(await getDBService());
                    nextSweep = Date.now() + 15 * 60_000;
                },
            );
        }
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
        stopMaintenance('reports');
        stopMaintenance('shareRevocations');
        stopMaintenance('shareExpiry');
        stopMaintenance('uploads');
        const { stopAppHost } = await import('./lib/server/apps/host');
        stopAppHost();
    }
}
