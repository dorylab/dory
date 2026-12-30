import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import type { Page } from '@playwright/test';

import { withReportCanvas } from '../../../apps/web/lib/work-documents/report-canvas';
import { initialWorkingState, versionContent } from '../../../apps/web/lib/work-documents/working-draft';

const workingCopies = new WeakMap<Page, () => WorkDocumentView | undefined>();
export function workingCopy(page: Page) {
    return workingCopies.get(page)?.();
}

export async function mockReportWorkingCopy(
    page: Page,
    document: WorkDocumentView,
    options: {
        userId?: string;
        beforeSave?: () => Promise<number | void>;
        saved?: (document: WorkDocumentView) => void;
        evidence?: WorkDocumentView['content']['evidence'];
    } = {},
) {
    let draft: ReportWorkingDraft | null = null;
    const saved = new Set<string>();
    const calls: string[] = [];
    workingCopies.set(page, () => (draft ? { ...document, title: draft.state.title, content: draft.state.content } : undefined));
    await page.route('**/api/work-documents/' + document.id + '/reviews*', route => route.fulfill({ json: { edits: [] } }));
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        if (input?.documentId !== document.id || !actionId.startsWith('report.workspace.')) return route.fallback();
        const reply = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        const conflict = () => route.fulfill({ status: 409, json: { ok: false, message: 'Report changed.' } });
        calls.push(actionId);
        if (actionId === 'report.workspace.analysis' && input.editor) {
            if (draft && draft.expectedReportRevision !== document.revision) draft = null;
            if (!draft && input.editor === 'open')
                draft = {
                    id: 'personal-copy',
                    documentId: document.id,
                    userId: options.userId ?? 'demo',
                    baseRevision: document.revision,
                    expectedReportRevision: document.revision,
                    revision: 1,
                    results: {},
                    state: withReportCanvas(initialWorkingState(document.title, structuredClone(document.content))),
                };
            return reply({ draft, sources: [] });
        }
        if (actionId === 'report.workspace.saveVersion' && saved.has(input.requestId)) return reply({ ...document, draft });
        if (!draft || !['report.workspace.saveDraft', 'report.workspace.saveVersion'].includes(actionId)) return route.fallback();
        if (draft.revision !== input.expectedDraftRevision || document.revision !== draft.expectedReportRevision) return conflict();
        if (actionId === 'report.workspace.saveDraft') {
            if ('evidence' in input) throw new Error('Client supplied untrusted evidence');
            const evidence = [
                ...draft.state.content.evidence,
                ...(options.evidence ?? []).filter(item => !draft!.state.content.evidence.some(existing => existing.artifactId === item.artifactId)),
            ];
            draft.state =
                input.editor === 'discard'
                    ? withReportCanvas(initialWorkingState(document.title, document.content))
                    : withReportCanvas({
                          ...draft.state,
                          title: input.title,
                          content: { ...draft.state.content, evidence, body: input.body, visuals: input.visuals, layouts: input.layouts, evidenceGroups: input.evidenceGroups },
                      });
            draft.revision++;
            return reply(draft);
        }
        const status = await options.beforeSave?.();
        if (status) return route.fulfill({ status, json: { ok: false, message: status === 409 ? 'Report changed. Read the latest version.' : 'Could not save report.' } });
        const content = versionContent(draft);
        document.title = draft.state.title;
        document.content = content;
        document.version = (document.version ?? document.revision) + 1;
        document.revision++;
        draft.state.content = content;
        draft.expectedReportRevision = document.revision;
        draft.revision++;
        saved.add(input.requestId);
        options.saved?.(structuredClone(document));
        return reply({ ...document, draft });
    });
    return {
        calls,
        saved,
        get draft() {
            return draft;
        },
    };
}
