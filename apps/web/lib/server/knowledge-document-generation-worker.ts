import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import 'server-only';

import type { DBService } from '@dory/database';
import { translate } from '@dory/i18n/translate';
import type { DocumentGenerationInput } from '@dory/shared/types/knowledge-document-draft';
import type { NextRequest } from 'next/server';

import { isAiSetupError } from '@/lib/ai/errors';
import { resolveAiExecution } from '@/lib/ai/execution/resolver';
import { WORK_MODEL_UNAVAILABLE } from '@/lib/work-documents/model-selection';
import { createAuthProxyHeaders, shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { hasDesktopDeviceSession } from '@/lib/auth/desktop-auth-cookies';
import { boundDesktopSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { isLocalUser } from '@/lib/auth/local-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { resolveLocalOrganizationAccess } from '@/lib/server/authz/authz.local';
import { desktopWorkspaceAccess } from '@/lib/server/authz/desktop-workspace';
import type { OrganizationAccess } from '@/lib/server/authz/types';
import { refreshMaintenance } from './maintenance';
import { captureDocumentGenerationRequest, restoreDocumentGenerationRequest } from './knowledge-document-generation-context';
import { DocumentDraftValidationError } from './knowledge-document-draft';
import { schemaAccess } from './knowledge-metadata';
import { generateDocumentDraft } from './knowledge-document-generation';

const runners = new WeakMap<DBService, DocumentGenerationRunner>();

// Persist only the authentication headers needed by cloud execution, encrypted at rest.
export async function documentGenerationExecutionContext(db: DBService, organizationId: string, req?: NextRequest): Promise<string | null> {
    const execution = await resolveAiExecution({ db, organizationId, req, role: 'action', includeModel: false });
    if (execution.transport !== 'cloud' && (!shouldProxyAuthRequest() || (req && hasDesktopDeviceSession(req.headers)))) return null;
    if (!req) throw new Error('Authentication is required for background cloud execution.');
    return captureDocumentGenerationRequest(req);
}

export async function taskAccess(db: DBService, organizationId: string, userId: string, req?: NextRequest): Promise<OrganizationAccess | null> {
    if (!shouldProxyAuthRequest()) return resolveLocalOrganizationAccess(organizationId, userId);
    if (!req) {
        const local = await db.organizations.resolveAnonymousAccess(organizationId, userId);
        if (!local) throw new Error('AUTH_REQUIRED');
        return local;
    }
    const session = await getSessionFromRequest(req);
    if (session?.user?.id !== userId) throw new Error('AUTH_REQUIRED');
    if (isLocalUser(session.user)) {
        if (resolveCurrentOrganizationId(session) !== organizationId) throw new Error('ACCESS_DENIED');
        const snapshot = boundDesktopSnapshot(req.headers);
        return snapshot ? desktopWorkspaceAccess(snapshot, organizationId, userId) : db.organizations.resolveAnonymousAccess(organizationId, userId);
    }
    const base = getCloudApiBaseUrl();
    if (!base) throw new Error('AUTH_REQUIRED');
    const response = await fetch(new URL(`/api/organization/access?organizationId=${encodeURIComponent(organizationId)}`, base), {
        headers: createAuthProxyHeaders(req.headers, base),
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) throw new Error('AUTH_REQUIRED');
    if (!response.ok) throw new Error('ACCESS_DENIED');
    const result = (await response.json()) as { code?: number; data?: { access?: OrganizationAccess } };
    return result.code === 0 ? (result.data?.access ?? null) : null;
}

class DocumentGenerationRunner {
    private running = false;
    private requested = false;
    constructor(private readonly db: DBService) {}

    wake() {
        this.requested = true;
        if (this.running) return;
        this.running = true;
        void this.drain()
            .catch(() => console.error('[document-generation] Worker failed; tasks will recover on the next scan.'))
            .finally(() => {
                this.running = false;
                if (this.requested) this.wake();
                else refreshMaintenance('knowledge');
            });
    }

    private async drain() {
        const store = this.db.knowledge.documentGeneration;
        do {
            this.requested = false;
            for (;;) {
                const task = await store.claim();
                if (!task) break;
                const token = task.leaseToken!;
                const controller = new AbortController();
                const heartbeat = setInterval(() => {
                    void store.heartbeat(task.id, token).catch(() => controller.abort());
                }, 30_000);
                heartbeat.unref?.();
                try {
                    const req = await restoreDocumentGenerationRequest(task.executionContext);
                    const access = await taskAccess(this.db, task.organizationId, task.createdBy, req);
                    if (
                        !access?.isMember ||
                        !access.permissions.knowledge?.write ||
                        !access.permissions.data?.read ||
                        access.userId !== task.createdBy ||
                        access.organizationId !== task.organizationId
                    )
                        throw new Error('ACCESS_DENIED');
                    const scope = {
                        organizationId: task.organizationId,
                        userId: task.createdBy,
                        knowledgeModelId: task.input.knowledgeModelId,
                        connectionId: task.input.connectionId,
                    };
                    await schemaAccess(this.db, scope, true, access);
                    const draft = await generateDocumentDraft(
                        {
                            db: this.db,
                            organizationId: task.organizationId,
                            userId: task.createdBy,
                            requestId: task.id,
                            req,
                            signal: controller.signal,
                        },
                        task.input,
                        progress => store.heartbeat(task.id, token, progress),
                    );
                    await schemaAccess(this.db, scope, true);
                    await store.complete(task.id, token, draft);
                } catch (error) {
                    if (isAiSetupError(error)) {
                        await store.fail(task.id, token, WORK_MODEL_UNAVAILABLE);
                        continue;
                    }
                    const code = error instanceof Error ? error.message : '';
                    const locale: DocumentGenerationInput['locale'] = task.input.locale;
                    const auth = code === 'AUTH_REQUIRED' || /\b401\b|unauthorized|session.*expired/i.test(code);
                    const message = auth
                        ? 'AUTH_REQUIRED'
                        : code === 'ACCESS_DENIED'
                          ? 'ACCESS_DENIED'
                          : error instanceof DocumentDraftValidationError
                            ? error.message
                            : code === translate(locale, 'Knowledge.Generation.TooLarge') || code === translate(locale, 'Knowledge.Generation.InvalidDraft')
                              ? code
                              : 'GENERATION_FAILED';
                    // Never persist provider payloads, schema content, or credentials in diagnostics.
                    await store.fail(task.id, token, message);
                } finally {
                    clearInterval(heartbeat);
                    controller.abort();
                }
            }
        } while (this.requested);
    }
}

export function getDocumentGenerationRunner(db: DBService) {
    let runner = runners.get(db);
    if (!runner) {
        runner = new DocumentGenerationRunner(db);
        runners.set(db, runner);
    }
    return runner;
}
