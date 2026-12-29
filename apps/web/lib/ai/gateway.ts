import { isGuestModel, guestCallOptions } from './guest-model';
import {
    generateText as sdkGenerateText,
    streamText as sdkStreamText,
    NoObjectGeneratedError,
    wrapLanguageModel,
    type ModelMessage,
    type ToolSet,
    type LanguageModelUsage,
    type OutputInterface,
    type SystemModelMessage,
} from 'ai';
import type { Context } from '@ai-sdk/provider-utils';
import { diagnosticCount, diagnosticError, diagnosticLabel, isDiagnosticTool, safeAiDiagnostics, safeUsageJson, type AiDiagnostics } from '@dory/shared/utils/ai-diagnostics';
import { assertAiQuotaAllowed, buildCloudflareAiGatewayHeaders, resolveAiEntitlements, type AiIdentityContext } from './usage-quota';

type AiUsageStatus = 'ok' | 'error' | 'aborted';

export type AiDebugInput = {
    instructions?: string | SystemModelMessage | Array<SystemModelMessage> | null;
    prompt?: string | null;
    messages?: ModelMessage[] | null;
};

export type AiDebugInfo = {
    requestId: string;
    feature?: string;
    model?: string;
    promptVersion?: number;
    algoVersion?: number;
    usage?: LanguageModelUsage;
    latencyMs?: number;
    diagnostics?: AiDiagnostics;
    fromCache?: boolean;
};

export type AiGatewayContext = {
    organizationId?: string | null;
    userId?: string | null;
    userEmail?: string | null;
    plan?: 'hobby' | 'pro';
    feature?: string;
    model?: string;
    promptVersion?: number;
    algoVersion?: number;
    requestId?: string;
    connectionId?: string | null;
    gateway?: string | null;
    provider?: string | null;
    traceId?: string | null;
    spanId?: string | null;
    costMicros?: number | null;
};

export type AiDebugOptions = {
    enabled?: boolean;
    onDebug?: (info: AiDebugInfo) => void;
};

export type AiMeteringOptions = {
    enabled?: boolean;
    onWrite?: (record: AiUsageRecord) => Promise<void> | void;
    onTrace?: (record: AiTraceRecord) => Promise<void> | void;
};

export type AiUsageRecord = {
    requestId: string;
    organizationId?: string | null;
    userId?: string | null;
    feature?: string;
    model?: string;
    promptVersion?: number;
    algoVersion?: number;
    usage?: LanguageModelUsage;
    latencyMs?: number;
    fromCache?: boolean;
    status?: AiUsageStatus;
    errorCode?: string | null;
    errorMessage?: string | null;
    gateway?: string | null;
    provider?: string | null;
    costMicros?: number | null;
    traceId?: string | null;
    spanId?: string | null;
    usageJson?: Record<string, unknown> | null;
};

export type AiTraceRecord = {
    requestId: string;
    organizationId?: string | null;
    userId?: string | null;
    feature?: string;
    model?: string;
    inputText?: string | null;
    outputText?: string | null;
    inputJson?: Record<string, unknown> | null;
    outputJson?: Record<string, unknown> | null;
    redacted?: boolean;
};

type GenerateTextOptions = Parameters<typeof sdkGenerateText>[0] & {
    captureContent?: boolean;
    context?: AiGatewayContext;
    debug?: AiDebugOptions;
    meter?: AiMeteringOptions;
};

type StreamTextOptions<TOOLS extends ToolSet> = Parameters<typeof sdkStreamText<TOOLS>>[0] & {
    context?: AiGatewayContext;
    debug?: AiDebugOptions;
    meter?: AiMeteringOptions;
};

type UsageLike = Pick<LanguageModelUsage, 'inputTokens' | 'inputTokenDetails' | 'outputTokens' | 'outputTokenDetails' | 'totalTokens'>;

function createRequestId(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
        return (crypto as { randomUUID: () => string }).randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createAiRequestId(): string {
    return createRequestId();
}

// Do not spread an SDK usage object: providers may include arbitrary response data
// in raw or even in fields nested under the token breakdowns.
function safeUsage(usage?: LanguageModelUsage): LanguageModelUsage | undefined {
    if (!usage) return;
    return {
        inputTokens: diagnosticCount(usage.inputTokens),
        outputTokens: diagnosticCount(usage.outputTokens),
        totalTokens: diagnosticCount(usage.totalTokens),
        inputTokenDetails: {
            noCacheTokens: diagnosticCount(usage.inputTokenDetails?.noCacheTokens),
            cacheReadTokens: diagnosticCount(usage.inputTokenDetails?.cacheReadTokens),
            cacheWriteTokens: diagnosticCount(usage.inputTokenDetails?.cacheWriteTokens),
        },
        outputTokenDetails: {
            textTokens: diagnosticCount(usage.outputTokenDetails?.textTokens),
            reasoningTokens: diagnosticCount(usage.outputTokenDetails?.reasoningTokens),
        },
    };
}

export async function recordAiUsage(options: {
    captureContent?: boolean;
    requestId: string;
    context?: AiGatewayContext;
    diagnostics?: AiDiagnostics;
    usage?: LanguageModelUsage;
    latencyMs?: number;
    fromCache?: boolean;
    status?: AiUsageStatus;
    error?: unknown;
    meter?: AiMeteringOptions;
    // Legacy arguments accepted but never read, including by debug and metering hooks.
    input?: AiDebugInput;
    outputText?: string | null;
    outputJson?: Record<string, unknown> | null;
}) {
    const { context, requestId, meter } = options;
    if (meter?.enabled === false) return;
    const status = options.status ?? 'ok';
    const usage = safeUsage(options.usage);
    const record: AiUsageRecord = {
        requestId,
        organizationId: context?.organizationId ?? null,
        userId: context?.userId ?? null,
        feature: diagnosticLabel(context?.feature),
        model: diagnosticLabel(context?.model),
        promptVersion: diagnosticCount(context?.promptVersion) ?? 1,
        algoVersion: diagnosticCount(context?.algoVersion),
        usage,
        usageJson: safeUsageJson({ ...usage, ...extractUsageFields(usage), diagnostics: options.diagnostics }),
        latencyMs: diagnosticCount(options.latencyMs),
        fromCache: options.fromCache ?? false,
        status,
        errorCode: status === 'aborted' ? 'ABORTED' : status === 'error' || options.error != null ? diagnosticError(options.error) : null,
        errorMessage: null,
        gateway: diagnosticLabel(inferGateway(context)) ?? null,
        provider: diagnosticLabel(inferProvider(context)) ?? null,
        costMicros: diagnosticCount(context?.costMicros) ?? null,
        traceId: context?.traceId ?? null,
        spanId: context?.spanId ?? null,
    };

    if (typeof process !== 'undefined' && process.env.AI_USAGE_LOG === '1') {
        console.info('[ai][usage]', JSON.stringify(record));
    }

    if (meter?.onWrite) await meter.onWrite(record);
    else await writeAiUsageToDatabase(record);

    if (options.captureContent === false) return;
    await meter?.onTrace?.({
        requestId,
        organizationId: context?.organizationId ?? null,
        userId: context?.userId ?? null,
        feature: diagnosticLabel(context?.feature),
        model: diagnosticLabel(context?.model),
        inputText: null,
        outputText: null,
        inputJson: null,
        outputJson: null,
        redacted: true,
    });
}

function extractUsageFields(usage?: LanguageModelUsage) {
    return {
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        reasoningTokens: usage?.outputTokenDetails.reasoningTokens ?? null,
        cachedInputTokens: usage?.inputTokenDetails.cacheReadTokens ?? null,
        totalTokens: usage?.totalTokens ?? null,
    };
}

function addTokenCounts(a: number | undefined, b: number | undefined): number | undefined {
    return a == null && b == null ? undefined : (a ?? 0) + (b ?? 0);
}

function addUsage(current: UsageLike, next: UsageLike): UsageLike {
    return {
        inputTokens: addTokenCounts(current.inputTokens, next.inputTokens),
        outputTokens: addTokenCounts(current.outputTokens, next.outputTokens),
        inputTokenDetails: {
            noCacheTokens: addTokenCounts(current.inputTokenDetails.noCacheTokens, next.inputTokenDetails.noCacheTokens),
            cacheReadTokens: addTokenCounts(current.inputTokenDetails.cacheReadTokens, next.inputTokenDetails.cacheReadTokens),
            cacheWriteTokens: addTokenCounts(current.inputTokenDetails.cacheWriteTokens, next.inputTokenDetails.cacheWriteTokens),
        },
        outputTokenDetails: {
            textTokens: addTokenCounts(current.outputTokenDetails.textTokens, next.outputTokenDetails.textTokens),
            reasoningTokens: addTokenCounts(current.outputTokenDetails.reasoningTokens, next.outputTokenDetails.reasoningTokens),
        },
        totalTokens: addTokenCounts(current.totalTokens, next.totalTokens),
    };
}

export function stepMeter() {
    let usage: LanguageModelUsage | undefined;
    const names = new Set<string>();
    return {
        record(step: { usage: LanguageModelUsage; toolCalls: ReadonlyArray<{ toolName: string }> }) {
            const next = safeUsage(step.usage);
            if (next) usage = usage ? addUsage(usage, next) : next;
            for (const call of step.toolCalls) if (isDiagnosticTool(call.toolName)) names.add(call.toolName);
        },
        get usage() {
            return usage;
        },
        get toolNames() {
            return Array.from(names);
        },
    };
}

function inferGateway(context?: AiGatewayContext): string | null {
    if (context?.gateway) return context.gateway;
    if (typeof process === 'undefined') return null;
    const envProvider = (process.env.DORY_AI_PROVIDER ?? '').trim().toLowerCase();
    if (envProvider === 'cloudflare' || envProvider === 'cloudflare-gateway') return 'cloudflare';
    const envBaseUrl = (process.env.DORY_AI_URL ?? '').trim().toLowerCase();
    if (!envBaseUrl) return null;
    if (envBaseUrl.includes('gateway.ai.cloudflare.com')) return 'cloudflare';
    return 'direct';
}

function inferProvider(context?: AiGatewayContext): string | null {
    if (context?.provider) return context.provider;
    if (typeof process === 'undefined') return null;
    const provider = (process.env.DORY_AI_PROVIDER ?? '').trim().toLowerCase();
    return provider || null;
}

let aiUsageDepsPromise: Promise<typeof import('@dory/database')> | null = null;

async function getAiUsageDeps() {
    if (!aiUsageDepsPromise) {
        aiUsageDepsPromise = import('@dory/database');
    }
    return aiUsageDepsPromise;
}

async function writeAiUsageToDatabase(record: AiUsageRecord): Promise<void> {
    try {
        const { getDBService } = await getAiUsageDeps();
        const db = await getDBService();
        const usage = extractUsageFields(record.usage);
        await db.aiUsage.writeEvent({
            requestId: record.requestId,
            organizationId: record.organizationId ?? null,
            userId: record.userId ?? null,
            feature: record.feature ?? null,
            model: record.model ?? null,
            promptVersion: record.promptVersion ?? null,
            algoVersion: record.algoVersion ?? null,
            status: record.status ?? 'ok',
            errorCode: record.errorCode ?? null,
            errorMessage: null,
            gateway: record.gateway ?? null,
            provider: record.provider ?? null,
            costMicros: record.costMicros ?? null,
            traceId: record.traceId ?? null,
            spanId: record.spanId ?? null,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            reasoningTokens: usage.reasoningTokens,
            cachedInputTokens: usage.cachedInputTokens,
            totalTokens: usage.totalTokens,
            usageJson: record.usageJson ?? null,
            latencyMs: record.latencyMs ?? null,
            fromCache: record.fromCache ?? false,
        });
    } catch {
        console.error('[ai][usage] failed to write ai_usage_events');
    }
}

function emitDebug(debug: AiDebugInfo, options?: AiDebugOptions) {
    if (options?.enabled !== false) options?.onDebug?.(debug);
}

function mergeCallHeaders(headers: Record<string, string | undefined> | undefined, extraHeaders: Record<string, string> | null): Record<string, string | undefined> | undefined {
    if (!extraHeaders) return headers;
    return {
        ...(headers ?? {}),
        ...extraHeaders,
    };
}

function debugInfo(context?: AiGatewayContext): AiDebugInfo {
    return {
        requestId: context?.requestId ?? createRequestId(),
        feature: diagnosticLabel(context?.feature),
        model: diagnosticLabel(context?.model),
        promptVersion: diagnosticCount(context?.promptVersion) ?? 1,
        algoVersion: diagnosticCount(context?.algoVersion),
    };
}

async function authorizedHeaders(guest: boolean, context?: AiGatewayContext) {
    if (guest) return buildCloudflareAiGatewayHeaders({}, inferGateway(context));
    const entitlements = await resolveAiEntitlements(context ?? {});
    assertAiQuotaAllowed(entitlements.quota);
    const effectiveContext: AiIdentityContext = {
        ...context,
        userEmail: entitlements.userEmail ?? context?.userEmail ?? null,
        plan: entitlements.plan ?? context?.plan,
    };
    return buildCloudflareAiGatewayHeaders(effectiveContext, inferGateway(context));
}

export async function generateText(options: GenerateTextOptions): Promise<Awaited<ReturnType<typeof sdkGenerateText>> & { debug: AiDebugInfo }> {
    const { context, debug: debugOptions, meter: configuredMeter, captureContent, ...callOptions } = options;
    const guest = isGuestModel(callOptions.model);
    const meter = guest ? { enabled: false } : configuredMeter;
    const startedAt = Date.now();
    const debug = debugInfo(context);
    const steps = stepMeter();
    let startedSteps = 0;
    let attempts = 0;
    // generateText emits onLanguageModelCallStart outside its retry loop.
    // Count actual V4 calls, without retaining the prompt or the model result.
    const model = callOptions.model;
    const measured =
        !guest && typeof model === 'object' && model.specificationVersion === 'v4'
            ? wrapLanguageModel({
                  model,
                  middleware: {
                      specificationVersion: 'v4',
                      wrapGenerate({ doGenerate }) {
                          attempts++;
                          return doGenerate();
                      },
                  },
              })
            : model;
    const retries = () => (measured === model ? undefined : Math.max(0, attempts - startedSteps));
    let result;
    try {
        const extraHeaders = await authorizedHeaders(guest, context);
        result = await sdkGenerateText({
            ...callOptions,
            ...(guest ? guestCallOptions : {}),
            model: measured,
            headers: mergeCallHeaders(callOptions.headers, extraHeaders),
            onStepStart: event => {
                startedSteps++;
                return (callOptions.onStepStart ?? callOptions.experimental_onStepStart)?.(event);
            },
            onStepEnd: event => {
                steps.record(event);
                return (callOptions.onStepEnd ?? callOptions.onStepFinish)?.(event);
            },
        });
    } catch (error) {
        const invalid = NoObjectGeneratedError.isInstance(error) ? error : undefined;
        await recordAiUsage({
            captureContent,
            requestId: debug.requestId,
            context,
            meter,
            status: callOptions.abortSignal?.aborted || diagnosticError(error) === 'ABORTED' ? 'aborted' : 'error',
            usage: steps.usage ?? invalid?.usage,
            diagnostics: { steps: startedSteps, toolNames: steps.toolNames, modelRetryCount: retries(), finishReason: invalid?.finishReason ?? 'error' },
            latencyMs: Date.now() - startedAt,
            error,
        });
        throw error;
    }

    debug.usage = safeUsage(result.usage);
    debug.latencyMs = Date.now() - startedAt;
    debug.diagnostics = safeAiDiagnostics({
        steps: result.steps.length,
        modelRetryCount: retries(),
        toolNames: steps.toolNames,
        finishReason: result.finishReason,
    });
    await recordAiUsage({
        captureContent,
        requestId: debug.requestId,
        context,
        meter,
        status: result.finishReason === 'error' ? 'error' : 'ok',
        usage: debug.usage,
        diagnostics: debug.diagnostics,
        latencyMs: debug.latencyMs,
    });
    if (captureContent !== false) emitDebug(debug, debugOptions);
    return Object.assign(result, { debug });
}

export async function streamText<TOOLS extends ToolSet>(
    options: StreamTextOptions<TOOLS>,
): Promise<ReturnType<typeof sdkStreamText<TOOLS>> & { debug: AiDebugInfo; debugReady: Promise<AiDebugInfo> }> {
    const { context, debug: debugOptions, meter: configuredMeter, ...callOptions } = options;
    const guest = isGuestModel(callOptions.model);
    const meter = guest ? { enabled: false } : configuredMeter;
    const startedAt = Date.now();
    const debug = debugInfo(context);
    let resolveDebugReady: (debug: AiDebugInfo) => void;
    const debugReady = new Promise<AiDebugInfo>(resolve => {
        resolveDebugReady = resolve;
    });

    let finalized = false;
    const steps = stepMeter();
    let startedSteps = 0;
    let attempts = 0;
    let pendingError: string | undefined;
    const finalize = async (status: AiUsageStatus, finishReason: string, usage?: LanguageModelUsage, error?: unknown) => {
        if (finalized) return;
        finalized = true;
        debug.usage = safeUsage(usage ?? steps.usage);
        debug.latencyMs = Date.now() - startedAt;
        debug.diagnostics = safeAiDiagnostics({
            steps: startedSteps,
            modelRetryCount: Math.max(0, attempts - startedSteps),
            toolNames: steps.toolNames,
            finishReason,
        });
        try {
            await recordAiUsage({
                requestId: debug.requestId,
                context,
                meter,
                status,
                error,
                usage: debug.usage,
                latencyMs: debug.latencyMs,
                diagnostics: debug.diagnostics,
            });
            emitDebug(debug, debugOptions);
        } finally {
            resolveDebugReady(debug);
        }
    };

    try {
        const extraHeaders = await authorizedHeaders(guest, context);
        const result = sdkStreamText<TOOLS, Context, OutputInterface<string, string, never>>({
            ...callOptions,
            ...(guest ? guestCallOptions : {}),
            headers: mergeCallHeaders(callOptions.headers, extraHeaders),
            onStepStart: event => {
                startedSteps++;
                return (callOptions.onStepStart ?? callOptions.experimental_onStepStart)?.(event);
            },
            onLanguageModelCallStart: event => {
                attempts++;
                pendingError = undefined;
                return (callOptions.onLanguageModelCallStart ?? callOptions.experimental_onLanguageModelCallStart)?.(event);
            },
            onStepEnd: event => {
                steps.record(event);
                return (callOptions.onStepEnd ?? callOptions.onStepFinish)?.(event);
            },
            onEnd: async event => {
                const failed = event.finishReason === 'error' || pendingError != null;
                await finalize(failed ? 'error' : 'ok', event.finishReason, event.usage, pendingError && { code: pendingError });
                await (callOptions.onEnd ?? callOptions.onFinish)?.(event);
            },
            onStepError: async event => {
                await finalize('error', 'error', undefined, event.error);
                await callOptions.onStepError?.(event);
            },
            onError: async event => {
                // An error part can still be retried by the SDK. Only keep its
                // category until the next attempt or a terminal step callback.
                pendingError = diagnosticError(event.error);
                if (!startedSteps) await finalize('error', 'error', undefined, event.error);
                return callOptions.onError?.(event);
            },
            onAbort: async event => {
                await finalize('aborted', 'abort');
                await callOptions.onAbort?.(event);
            },
        } as Parameters<typeof sdkStreamText<TOOLS, Context, OutputInterface<string, string, never>>>[0]);

        return Object.assign(result, { debug, debugReady });
    } catch (error) {
        await finalize('error', 'error', undefined, error);
        throw error;
    }
}
