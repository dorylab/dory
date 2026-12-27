import type { WorkReasoningEffort } from '@dory/shared/types/chat';
import { MAX_ISSUE_RETRIES, MAX_PROGRESS_PUBLICATIONS, type CheckpointResult } from '@dory/shared/types/chat-checkpoints';

import 'server-only';

import { chartGrainDiagnostic, isChartTimeAxis } from '@dory/shared/utils/chat-chart';
import { isStepCount, ToolLoopAgent, type LanguageModel, type StopCondition, type ToolSet } from 'ai';

import { guestCallOptions, isGuestModel } from '../guest-model';
import { getSqlResultFromPart } from '@/lib/agent-runs/sql-result';
import { recordAiUsage, type AiDebugInput, type AiGatewayContext } from '@/lib/ai/gateway';

import { isWorkReadTool } from '@/lib/chat-context/work-queue';
import { formatChatToolError, repairWorkToolInput } from './work-tool-input';
import { workToolRecovery } from './work-tool-recovery';
import { emptyQueryReminder } from './empty-query-reminder';

type BuildDoryChatAgentOptions<TOOLS extends ToolSet> = {
    model: LanguageModel;
    tools: TOOLS;
    hasAttachments?: boolean;
    singleTool?: 'workImport' | 'workWrite';
    instructions: string;
    temperature?: number;
    reasoning?: WorkReasoningEffort;
    maxSteps?: number;
    structuredCompletion?: boolean;
    steer?: () => Promise<string | undefined>;
    onToolInputError?: (call: { toolName: string; toolCallId: string; input: string }, error: unknown) => Promise<boolean>;
    onSummaryInputError?: (error: unknown) => Promise<void>;
    checkpoint?: { inspect: () => Promise<CheckpointResult | null>; invalid: () => Promise<unknown> };
    requiredReport?: { status: () => Promise<'missing' | 'draft' | 'ready' | null> };
    headers?: Record<string, string | undefined> | null;
    context: AiGatewayContext;
    requestId: string;
    startedAt?: number;
    debugInput?: AiDebugInput;
    recordUsage?: typeof recordAiUsage;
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
    let redirected = false;

    return new ToolLoopAgent({
        model: options.model,
        ...(isGuestModel(options.model) ? guestCallOptions : {}),
        tools: options.tools,
        toolsContext: {} as never,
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
            await (options.recordUsage ?? recordAiUsage)({
                requestId: `${options.requestId}:tool-repair:${toolCall.toolCallId}`,
                context: options.context,
                input: options.debugInput ?? { instructions: options.instructions, messages: null, prompt: null },
                latencyMs: Date.now() - startedAt,
                status: 'ok',
                outputJson: { kind: 'tool_input_repaired', toolCallId: toolCall.toolCallId, toolName: toolCall.toolName, originalInput: toolCall.input, repairedInput: repaired },
            });
            return { ...toolCall, input: repaired };
        },
        instructions: options.instructions,
        temperature: options.temperature,
        reasoning: options.reasoning,
        stopWhen: [
            ({ steps }) => Boolean(options.singleTool && (invalidInputStopped || steps.length > MAX_ISSUE_RETRIES || workToolRecovery(steps, options.tools)?.kind !== 'repair')),
            isStepCount((options.maxSteps ?? 12) + (options.checkpoint ? MAX_PROGRESS_PUBLICATIONS + 3 : 0) + 1),
            ...(options.structuredCompletion ? [] : [stopAfterManualSqlResult<TOOLS>()]),
            ({ steps }) =>
                steps.some(step =>
                    step.toolResults.some(result => {
                        const output: unknown = result.output;
                        return result.toolName === 'finishAnalysis' && Boolean(output && typeof output === 'object' && 'ok' in output && output.ok === true);
                    }),
                ),
        ],
        prepareStep: async ({ stepNumber, steps, messages }) => {
            const checkpoint = await options.checkpoint?.inspect();
            const recovery = options.checkpoint || options.singleTool ? workToolRecovery(steps, options.tools) : undefined;
            const businessSteps = options.checkpoint ? steps.filter(step => step.toolCalls.some(call => call.toolName !== 'publishProgress')).length : stepNumber;
            const saveAttempted = steps.some(step =>
                step.toolCalls.some(
                    call =>
                        call.toolName === 'finishAnalysis' &&
                        !step.toolResults.some(result => result.toolCallId === call.toolCallId && result.output && typeof result.output === 'object' && 'control' in result.output),
                ),
            );
            if (invalidInputStopped || saveAttempted || checkpoint?.stopped || businessSteps >= (options.maxSteps ?? 12)) {
                return {
                    toolChoice: 'none' as const,
                    activeTools: [],
                    instructions: `${options.instructions}\n${saveAttempted ? 'Conclusion saving was already attempted. Do not retry any saving tool. Answer with the available analysis and explain any save failure; do not claim the conclusions were saved.' : checkpoint?.stopped ? 'Execution budget exhausted or recovery stopped. Explain the interruption and which steps remain unfinished. Any SQL without a successful query result is unexecuted; do not present it as completed analysis. Do not call more tools.' : 'Tool budget exhausted. Answer from the available evidence and explain any unfinished work. Do not call more tools or claim unfinished work is complete.'}`,
                };
            }
            const blocked = steps
                .at(-1)
                ?.toolResults.find(result => result.output && typeof result.output === 'object' && 'control' in result.output && result.output.control === 'answer_required');
            if (blocked || recovery?.kind === 'stop')
                return {
                    toolChoice: 'none' as const,
                    activeTools: [],
                    instructions: `${options.instructions}\nDo not call additional tools. Explain the last result and any unfinished work in the user's language. For pending approval refer to the Work card. Never claim an unverified change succeeded.`,
                };
            if (options.singleTool) {
                const name = options.singleTool as keyof TOOLS & string;
                return {
                    activeTools: [name],
                    toolChoice: { type: 'tool' as const, toolName: name },
                    instructions: options.instructions + (recovery?.instructions ?? ''),
                };
            }
            if (recovery) {
                return {
                    toolChoice: 'required' as const,
                    activeTools: recovery.activeTools,
                    instructions: options.instructions + recovery.instructions,
                };
            }
            const reportStatus = await options.requiredReport?.status();
            const reportPending = Boolean(reportStatus && reportStatus !== 'ready');
            const reportInstruction = reportPending
                ? `\nThe requested report is ${reportStatus === 'missing' ? 'not created: call createWorkReport with title, markdown: "", visuals: [], status: "draft" only. Gather any necessary evidence before adding visuals' : 'still a draft: gather any necessary verified evidence, readWorkReport and updateWorkReport with status: ready'}. Report tools are available; the server manages execution stages. Do not substitute a Markdown chat response for saving the report. Do not confuse the previous ready report with a successful update in this turn.`
                : '';

            const queryCompleted = steps
                .at(-1)
                ?.toolResults.some(
                    result =>
                        ['sqlRunner', 'queryAttachment'].includes(result.toolName) &&
                        result.output &&
                        typeof result.output === 'object' &&
                        !('control' in result.output) &&
                        (!('ok' in result.output) || result.output.ok !== false),
                );
            const chartReminder =
                queryCompleted && !reportStatus && 'chartBuilder' in options.tools
                    ? '\nBefore answering, consider whether these verified results support a useful trend, comparison or composition chart. If so call chartBuilder with the result Artifact and correct grain. Respect SQL-only/no-chart requests; do not chart a single fact, ambiguous grain or insufficient data. Never substitute YTD for annual values.'
                    : '';
            const grainHints = chartReminder
                ? (steps.at(-1)?.toolResults ?? [])
                      .flatMap(result => {
                          if (!['sqlRunner', 'queryAttachment'].includes(result.toolName)) return [];
                          const query = getSqlResultFromPart(result);
                          if (!query?.ok) return [];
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
                toolChoice: reportPending ? ('required' as const) : ('auto' as const),
                ...(reportStatus
                    ? {
                          // The report registry renders charts from verified artifacts. A
                          // second chat-only preview cannot satisfy a report request.
                          activeTools: Object.keys(options.tools).filter(name => name !== 'finishAnalysis' && (!reportPending || name !== 'chartBuilder')) as (keyof TOOLS &
                              string)[],
                      }
                    : {}),
                instructions: `${options.instructions}${reportInstruction}${emptyQueryReminder(steps)}${chartReminder}${grainHints}`,
            };
        },
        headers: options.headers ?? undefined,
        onEnd: async event => {
            await (options.recordUsage ?? recordAiUsage)({
                requestId: options.requestId,
                context: options.context,
                input: options.debugInput ?? {
                    instructions: options.instructions,
                    messages: null,
                    prompt: null,
                },
                usage: event.usage,
                latencyMs: Date.now() - startedAt,
                status: 'ok',
                outputText: event.text,
                outputJson: {
                    finishReason: event.finishReason,
                    text: event.text,
                    steps: event.steps.length,
                },
            });
        },
    });
}
