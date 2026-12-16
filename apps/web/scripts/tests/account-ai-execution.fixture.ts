import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { getDBService } from '@dory/database';
import type { NextRequest } from 'next/server';
import { setDesktopAiConsent } from '@/lib/ai/desktop-guest-store';
import { resolveAiExecution, resolveAiLanguageModel, resolveAiRouteProxy } from '@/lib/ai/execution/resolver';
import { generateWorkspaceAnalysisText } from '@/lib/ai/workspace-analysis';
import { clearDesktopAuthSnapshot, desktopSessionBinding, getDesktopAuthSnapshotPath, writeDesktopAuthSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { reviewSchemaComparison } from '@/lib/comparison/ai-review';
import { resolveAiAvailability } from '@/lib/server/ai-availability';

export async function checkAccountAiExecution(t: TestContext, req: NextRequest, cloud: string) {
    const userId = req.headers.get('x-dory-guest-id')!;
    const organizationId = randomUUID();
    const db = await getDBService();
    writeDesktopAuthSnapshot({
        sessionBinding: desktopSessionBinding(req.headers),
        localWorkspace: { id: organizationId, name: 'Dory', slug: 'dory' },
        user: { id: userId, email: null, emailVerified: false, image: null, name: null },
        activeOrganizationId: organizationId,
        organization: null,
    });
    t.after(() => clearDesktopAuthSnapshot());
    const consent = (allow: boolean) => setDesktopAiConsent(getDesktopAuthSnapshotPath()!, userId, cloud, allow);
    const sent: { path: string; signal: AbortSignal }[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
        assert.equal(new URL(url).origin, cloud);
        const headers = new Headers(init.headers);
        assert.ok(headers.get('cookie')?.includes(req.headers.get('cookie')!));
        assert.ok(!headers.has('x-dory-guest-token') && !headers.has('x-dory-guest-installation'));
        assert.ok(init.signal && !init.signal.aborted);
        sent.push({ path: new URL(url).pathname, signal: init.signal });
        return Response.json({ text: 'ok', content: [] });
    });

    // There is no deployment status endpoint in this fixture. The transport is still known.
    for (const purpose of ['default', 'workspace-analysis'] as const) {
        const availability = await resolveAiAvailability({ db, organizationId, req, anonymous: false, access: null, purpose });
        assert.equal(availability.status, 'hosted');
    }
    const analysis = () => generateWorkspaceAnalysisText({ req, userId, organizationId, feature: 'table_summary', prompt: 'column metadata' });
    const route = { req, role: 'chat', proxy: { pathname: '/api/ai/stream', body: { prompt: 'user SQL' } } } as const;
    await assert.rejects(resolveAiExecution({ req, role: 'title' }), /AI_GUEST_CONSENT_REQUIRED/);
    await assert.rejects(resolveAiRouteProxy(route), /AI_GUEST_CONSENT_REQUIRED/);
    await assert.rejects(analysis(), /AI_GUEST_CONSENT_REQUIRED/);
    assert.equal(sent.length, 0);

    consent(true);
    const execution = await resolveAiLanguageModel({ req, role: 'chat' });
    assert.equal(execution.guest, false);
    assert.equal(execution.guestAuth, undefined);
    const model = execution.model as LanguageModelV4;
    await model.doGenerate({ prompt: [] });
    await resolveAiRouteProxy(route);
    assert.equal(await analysis(), 'ok');
    assert.deepEqual(
        sent.map(item => item.path),
        ['/api/ai/model/generate', '/api/ai/stream', '/api/ai/workspace-analysis'],
    );

    // Revocation between body construction and fetch must also prevent a send.
    await assert.rejects(resolveAiRouteProxy({ ...route, proxy: { ...route.proxy, buildBody: () => consent(false) } }), /AI_GUEST_CONSENT_REQUIRED/);
    assert.ok(sent.every(item => item.signal.aborted));
    consent(true);
    await assert.rejects(async () => model.doStream({ prompt: [] }), /AI_GUEST_CONSENT_REQUIRED/);
    assert.equal(sent.length, 3);

    consent(false);
    // Automatic review must not claim work without permission, or block a workspace model.
    const review = () => reviewSchemaComparison({ db, req, userId, organizationId, comparisonId: 'comparison', runId: 'run' });
    t.mock.method(db.comparisons, 'getRun', async () => ({ status: 'success', aiReviewStatus: 'pending', summary: {}, coverage: {}, artifactRef: {} }));
    const claim = t.mock.method(db.comparisons, 'claimAiReview', async () => null);
    await assert.rejects(review(), /AI_GUEST_CONSENT_REQUIRED/);
    assert.equal(claim.mock.callCount(), 0);
    await db.organizationAiProviders.create({
        organizationId,
        createdByUserId: userId,
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'local',
        isDefault: true,
    });
    await assert.rejects(review(), /already running/);
    assert.equal(claim.mock.callCount(), 1);
    assert.equal(sent.length, 3);
}
