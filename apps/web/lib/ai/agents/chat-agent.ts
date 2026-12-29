import type { Locale } from '@dory/i18n/routing';
import type { WorkReasoningEffort } from '@dory/shared/types/chat';
import { MAX_ISSUE_RETRIES, MAX_PROGRESS_PUBLICATIONS, type CheckpointResult } from '@dory/shared/types/chat-checkpoints';

import 'server-only';

import { chartGrainDiagnostic, isChartTimeAxis } from '@dory/shared/utils/chat-chart';
import { isStepCount, ToolLoopAgent, type LanguageModel, type StopCondition, type ToolSet } from 'ai';

import { guestCallOptions, isGuestModel } from '../guest-model';
import { getSqlResultFromPart } from '@/lib/agent-runs/sql-result';
import { recordAiUsage, stepMeter, type AiGatewayContext } from '@/lib/ai/gateway';

import { isWorkReadTool } from '@/lib/chat-context/work-queue';
import { formatChatToolError, repairWorkToolInput } from './work-tool-input';
import { guardRecoveryText } from './recovery-text';
import { workToolRecovery } from './work-tool-recovery';
import { emptyQueryReminder } from './empty-query-reminder';

const finalAnswerInstruction =
    'This is the final answer. No more tools or automatic retries will run this turn. Ignore earlier retry instructions. Never promise another attempt. If a step failed, explain what remains unfinished and what the user can do next in their language.';

type BuildDoryChatAgentOptions<TOOLS extends ToolSet> = {
    model: LanguageModel;
    locale?: Locale;
    tools: TOOLS;
    hasAttachments?: boolean;
    singleTool?: 'workImport' | 'workWrite';
    approvalRequested?: boolean;
    instructions: string;
    memory?: () => { instruction: string; blocked: boolean };
    temperature?: number;
    reasoning?: WorkReasoningEffort;
    maxSteps?: number;
    structuredCompletion?: boolean;
    steer?: () => Promise<string | undefined>;
    onToolInputError?: (call: { toolName: string; toolCallId: string; input: string }, error: unknown) => Promise<boolean>;
    onSummaryInputError?: (error: unknown) => Promise<void>;
    checkpoint?: { prepareRetry?: (toolCallId?: string) => void; inspect: () => Promise<CheckpointResult | null>; invalid: () => Promise<unknown> };
    requiredReport?: { status: () => Promise<'missing' | 'draft' | 'ready' | null> };
    headers?: Record<string, string | undefined> | null;
    context: AiGatewayContext;
    requestId: string;
    startedAt?: number;
    onTextToolCall?: () => void;
    recordUsage?: typeof recordAiUsage;
    onUsageProgress?: (usage: Parameters<typeof recordAiUsage>[0]) => void;
};

function isManualExecutionRequired(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    const record = value as Record<string, any>;
    return record.type === 'sql-result' && record.ok === false && record.manualExecution?.required === true;
}

function stopAfterManualSqlResult<TOOLS extends ToolSet>(): StopCondition<TOOLS> {
    return ({ steps }) =>
        steps.some(step =>
            step.toolResults.some(toolResult => {
                const output = (toolResult as any).output;
                if (isManualExecutionRequired(output)) return true;
                if (output && typeof output === 'object' && output.type === 'json') {
                    return isManualExecutionRequired(output.value);
                }
                return false;
            }),
        );
}

export function buildDoryChatAgent<TOOLS extends ToolSet>(options: BuildDoryChatAgentOptions<TOOLS>) {
    const startedAt = options.startedAt ?? Date.now();
    let invalidInputStopped = false;
    let repairs = 0;
    let retries = 0;
    let attempts = 0;
    let startedSteps = 0;
    const meter = stepMeter();
    const maxBusinessSteps = options.maxSteps ?? 12;
    const maxProgressSteps = options.checkpoint ? MAX_PROGRESS_PUBLICATIONS + 3 : 0;
    const maxToolSteps = maxBusinessSteps + maxProgressSteps;
    let redirected = false;

    return new ToolLoopAgent({
        model: options.model,
        ...(isGuestModel(options.model) ? guestCallOptions : {}),
        tools: options.tools,
        toolsContext: {} as never,
        // Keep consumed tokens from completed steps if the stream aborts before model onEnd.
        onStepEnd: step => {
            meter.record(step);
            options.onUsageProgress?.({
                requestId: options.requestId,
                context: options.context,
                usage: meter.usage,
                diagnostics: { steps: step.stepNumber + 1, toolNames: meter.toolNames, retryCount: retries + repairs, modelRetryCount: Math.max(0, attempts - startedSteps) },
            });
        },
        onStepStart: () => {
            startedSteps++;
        },
        onLanguageModelCallStart: () => {
            attempts++;
        },
        repairToolCall: async ({ toolCall, error }) => {
            if (toolCall.toolName === 'publishProgress') {
                await options.checkpoint?.invalid();
                return null;
            }
            if (toolCall.toolName === 'finishAnalysis') {
                await options.onSummaryInputError?.(error);
                return null;
            }
            const repaired = repairWorkToolInput(toolCall.toolName, toolCall.input);
            if (!repaired) {
                invalidInputStopped ||= Boolean(await options.onToolInputError?.(toolCall, new Error(formatChatToolError(error))));
                return null;
            }
            repairs++;
            return { ...toolCall, input: repaired };
        },
        instructions: options.instructions,
        temperature: options.temperature,
        reasoning: options.reasoning,
        stopWhen: [
            ({ steps }) => Boolean(options.singleTool && (invalidInputStopped || steps.length > MAX_ISSUE_RETRIES || workToolRecovery(steps, options.tools)?.kind !== 'repair')),
            // The SDK counts every generation, including the final tool-free answer.
            isStepCount(maxToolSteps + 1),
            ...(options.structuredCompletion ? [] : [stopAfterManualSqlResult<TOOLS>()]),
            ({ steps }) =>
                steps.some(step =>
                    step.toolResults.some(result => {
                        const output: unknown = result.output;
                        if (result.toolName === 'requestInput') return true;
                        return result.toolName === 'finishAnalysis' && Boolean(output && typeof output === 'object' && 'ok' in output && output.ok === true);
                    }),
                ),
        ],
        prepareStep: async ({ stepNumber, steps, model, messages }) => {
            const memory = options.memory?.();
            const instructions = memory?.instruction ? options.instructions + '\n' + memory.instruction : options.instructions;
            if (memory?.blocked) return { instructions, toolChoice: 'none' as const, activeTools: [] };
            const checkpoint = await options.checkpoint?.inspect();
            const recovery = options.checkpoint || options.singleTool ? workToolRecovery(steps, options.tools) : undefined;
            options.checkpoint?.prepareRetry?.(recovery?.kind === 'repair' ? recovery.retryOf : undefined);
            const guarded = (recovering: boolean) => guardRecoveryText(model, options.locale, recovering, options.onTextToolCall);
            const businessSteps = options.checkpoint ? steps.filter(step => step.toolCalls.some(call => call.toolName !== 'publishProgress')).length : stepNumber;
            const saveAttempted = steps.some(step =>
                step.toolCalls.some(
                    call =>
                        call.toolName === 'finishAnalysis' &&
                        !step.toolResults.some(result => result.toolCallId === call.toolCallId && result.output && typeof result.output === 'object' && 'control' in result.output),
                ),
            );
            if (invalidInputStopped || saveAttempted || checkpoint?.stopped || businessSteps >= maxBusinessSteps || stepNumber >= maxToolSteps) {
                return {
                    model: guarded(true),
                    toolChoice: 'none' as const,
                    activeTools: [],
                    instructions: `${instructions}\n${finalAnswerInstruction}\n${saveAttempted ? 'Conclusion saving was already attempted. Do not retry any saving tool. Answer with the available analysis and explain any save failure; do not claim the conclusions were saved.' : checkpoint?.stopped ? 'Execution budget exhausted or recovery stopped. Explain the interruption and which steps remain unfinished. Any SQL without a successful query result is unexecuted; do not present it as completed analysis. Do not call more tools.' : 'Tool budget exhausted. Answer from the available evidence and explain any unfinished work. Do not call more tools or claim unfinished work is complete.'}`,
                };
            }
            const blocked = steps
                .at(-1)
                ?.toolResults.find(result => result.output && typeof result.output === 'object' && 'control' in result.output && result.output.control === 'answer_required');
            if (blocked || recovery?.kind === 'stop')
                return {
                    model: guarded(true),
                    toolChoice: 'none' as const,
                    activeTools: [],
                    instructions: `${instructions}\n${finalAnswerInstruction} Explain the last result in the user's language. For pending approval refer to the Work card. Never claim an unverified change succeeded.`,
                };
            if (recovery?.kind === 'repair') retries++;
            if (options.singleTool) {
                const name = options.singleTool as keyof TOOLS & string;
                return {
                    model: guarded(Boolean(recovery)),
                    activeTools: [name],
                    toolChoice: { type: 'tool' as const, toolName: name },
                    instructions: instructions + (recovery?.instructions ?? ''),
                };
            }
            if (recovery) {
                return {
                    model: guarded(true),
                    toolChoice: 'required' as const,
                    activeTools: recovery.activeTools,
                    instructions: instructions + recovery.instructions,
                };
            }
            // Duplicate or invalid progress can consume SDK steps without advancing the checkpoint.
            // Withdraw only the progress tool and leave the remaining business steps available.
            const progressExhausted = options.checkpoint && (checkpoint?.publicationsRemaining === 0 || stepNumber - businessSteps >= maxProgressSteps);
            const reportStatus = await options.requiredReport?.status();
            const reportPending = Boolean(reportStatus && reportStatus !== 'ready');
            const reportInstruction = reportPending
                ? `\nThe requested report is ${reportStatus === 'missing' ? 'not created: call createWorkReport with title, markdown: "", visuals: [], status: "draft" only. Gather any necessary evidence before adding visuals' : 'still a draft: gather any necessary verified evidence, readWorkReport and updateWorkReport with status: ready'}. Report tools are available; the server manages execution stages. Do not substitute a Markdown chat response for saving the report. Do not confuse the previous ready report with a successful update in this turn.`
                : '';

            const completedQueries = (steps.at(-1)?.toolResults ?? []).flatMap(result => {
                const query = getSqlResultFromPart(result);
                return query?.ok ? [query] : [];
            });
            const chartReminder =
                completedQueries.length > 0 && !reportStatus && 'chartBuilder' in options.tools
                    ? '\nBefore answering, consider whether these verified results support a useful trend, comparison or composition chart. If so call chartBuilder with the returned artifactId and correct grain. Use source-side aggregates for totals and never extrapolate a preview or ranked search into full proportions. Respect SQL-only/no-chart requests; do not chart a single fact, ambiguous grain or insufficient data. Never substitute YTD for annual values.'
                    : '';
            const grainHints = chartReminder
                ? completedQueries
                      .flatMap(query => {
                          const rows = query.previewRows ?? [];
                          const x = Object.keys(rows[0] ?? {}).find(key => isChartTimeAxis({ chartType: 'line', xKey: key }, rows));
                          const hint = x && chartGrainDiagnostic(rows, x);
                          return hint ? [`\nChart data check: ${hint}`] : [];
                      })
                      .join('')
                : '';
            // Never change a call in flight. A read-only redirect becomes the latest user
            // instruction in the existing loop and cannot grant access to extra tools.
            const redirect =
                !redirected && stepNumber > 0 && !reportPending && steps.every(step => step.toolCalls.every(call => isWorkReadTool(call.toolName)))
                    ? await options.steer?.()
                    : undefined;
            // The SDK carries prepareStep messages forward. Append this instruction only once per turn.
            if (redirect) redirected = true;
            return {
                ...(redirect
                    ? {
                          messages: [
                              ...messages,
                              {
                                  role: 'user' as const,
                                  content: 'Update the scope of this same task using the following new instruction. Reuse completed steps where applicable.\n' + redirect,
                              },
                          ],
                      }
                    : {}),
                ...(Object.keys(options.tools).length > 0 && { model: guarded(false) }),
                // Start an explicit approval request with a tool step. Inspection is allowed;
                // never force a particular mutation or repeat a submitted proposal.
                toolChoice: reportPending || (options.approvalRequested && stepNumber === 0) ? ('required' as const) : ('auto' as const),
                ...(reportStatus || progressExhausted
                    ? {
                          activeTools: Object.keys(options.tools).filter(
                              name =>
                                  !(reportStatus && name === 'finishAnalysis') && !(reportPending && name === 'chartBuilder') && !(progressExhausted && name === 'publishProgress'),
                          ) as (keyof TOOLS & string)[],
                      }
                    : {}),
                instructions: `${instructions}${reportInstruction}${emptyQueryReminder(steps)}${chartReminder}${grainHints}`,
            };
        },
        headers: options.headers ?? undefined,
        onEnd: async event => {
            await (options.recordUsage ?? recordAiUsage)({
                requestId: options.requestId,
                context: options.context,
                usage: event.usage,
                latencyMs: Date.now() - startedAt,
                status: event.finishReason === 'error' ? 'error' : 'ok',
                diagnostics: {
                    steps: event.steps.length,
                    finishReason: event.finishReason,
                    retryCount: retries + repairs,
                    modelRetryCount: Math.max(0, attempts - startedSteps),
                    toolNames: event.steps.flatMap(step => step.toolCalls.map(call => call.toolName)),
                },
            });
        },
    });
}
