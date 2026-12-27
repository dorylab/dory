import type { DBService } from '@dory/database';
import { interruptionCode } from '@/lib/ai/chat-response-state';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import type { AnalysisScope } from '@dory/shared/types/work-document';

type ChatRunEnd = {
    isAborted?: boolean;
    finishReason?: string;
    outcome?: { status: 'completed' | 'failed' | 'aborted' | 'unknown' };
};

export function createChatAgentRunLifecycle(options: {
    works: Pick<DBService['works'], 'startChatTurn' | 'finishChatTurn'>;
    organizationId: string;
    userId: string;
    chatId: string;
    externalSessionId?: string;
    requestId: string;
    connectionId?: string | null;
    database?: string | null;
    title?: string | null;
    signal: AbortSignal;
    requireSummary?: boolean;
    reviewDefinitions?: boolean;
    progressCheckpoints?: boolean;
    workspaceActions?: boolean;
    reportCreationKey?: string;
    reportReadOnly?: boolean;
    workReadOnly?: boolean;
    reportRequirements?: { requireChart: boolean; chartType?: string; visualTypes?: Array<'chart' | 'metric' | 'table'> };
    outputIntent?: 'answer' | 'report';
    reportLayout?: 'dashboard' | 'document';
    reportTarget?: { documentId: string; targetVisualId?: string; sourceRunId?: string; chartType?: string; requireChart?: boolean };
    analysisScope?: AnalysisScope;
    knowledgeScope?: import('./knowledge-access').KnowledgeScope;
}) {
    let workPromise: ReturnType<typeof options.works.startChatTurn> | undefined;
    let finishPromise: Promise<void> | undefined;
    let hasError = false;

    const finish = (event: ChatRunEnd, completion?: ChatCompletion): Promise<void> => {
        if (finishPromise) return finishPromise;
        if (!workPromise) return Promise.resolve();

        // A successful handoff to the approval UI ends the model turn. Marking
        // the run as failed would invalidate its one-time approval immediately.
        const awaitingApproval =
            completion?.status === 'partial' &&
            completion.unfinished.includes('APPROVAL_PENDING') &&
            !completion.unfinished.some(code =>
                ['EXECUTION_INTERRUPTED', 'RESPONSE_TRUNCATED', 'CONTENT_FILTERED', 'TEXT_TOOL_CALL', 'WRITE_UNCONFIRMED', 'ACCESS_DENIED'].includes(code),
            );
        const outcome =
            event.isAborted || options.signal.aborted || event.outcome?.status === 'aborted' || completion?.status === 'aborted'
                ? 'aborted'
                : hasError ||
                    interruptionCode(event.finishReason) ||
                    (completion?.status === 'partial' && !awaitingApproval) ||
                    completion?.status === 'failed' ||
                    event.outcome?.status === 'failed' ||
                    event.finishReason === 'error'
                  ? 'failed'
                  : event.outcome?.status === 'completed' || (event.finishReason && event.finishReason !== 'unknown' && event.finishReason !== 'other')
                    ? 'completed'
                    : 'failed';

        finishPromise = workPromise.then(async work => {
            await options.works.finishChatTurn({
                organizationId: options.organizationId,
                userId: options.userId,
                workId: work.workId,
                requestId: options.requestId,
                outcome,
                requireSummary: options.requireSummary,
            });
        });
        return finishPromise;
    };

    return {
        resolve() {
            workPromise ??= options.works.startChatTurn({
                organizationId: options.organizationId,
                userId: options.userId,
                connectionId: options.connectionId ?? null,
                tokenId: null,
                externalSessionId: options.externalSessionId ?? `chat:${options.chatId}`,
                title: options.title ?? 'Chat Agent Run',
                metadata: {
                    reviewDefinitions: options.reviewDefinitions,
                    reportCreationKey: options.reportCreationKey,
                    reportReadOnly: options.reportReadOnly,
                    workReadOnly: options.workReadOnly,
                    reportRequirements: options.reportRequirements,
                    outputIntent: options.outputIntent,
                    reportLayout: options.reportLayout,
                    reportTarget: options.reportTarget,
                    knowledgeScope: options.knowledgeScope,
                    chatId: options.chatId,
                    source: 'internal_chat',
                    progressCheckpoints: options.progressCheckpoints,
                    workspaceActions: options.workspaceActions,
                    database: options.database,
                    ...(options.analysisScope ? { analysisScope: options.analysisScope } : {}),
                },
                requestId: options.requestId,
            });
            return workPromise;
        },
        finish,
        fail() {
            hasError = true;
            return finish({ outcome: { status: 'failed' } });
        },
    };
}
