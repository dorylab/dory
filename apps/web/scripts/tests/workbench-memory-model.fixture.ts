type ModelCall = { prompt: string; captureContent?: boolean; context: { feature: string } };
type Trace = { captureContent?: boolean };

export const model = {
    supportsPrivateContext: true,
    traces: [] as Array<Trace | undefined>,
    modelCalls: [] as ModelCall[],
};

export async function resolveAiLanguageModel({ traceIdentity }: { traceIdentity?: Trace }) {
    model.traces.push(traceIdentity);
    return { model: {}, preset: {}, modelName: 'test', supportsPrivateContext: model.supportsPrivateContext };
}

export async function generateText(input: ModelCall) {
    model.modelCalls.push(input);
    return {
        finishReason: 'stop',
        output: { title: 'SQL', explanation: 'Done', risk: 'low', fixedSql: 'SELECT paid_at FROM orders', usedKnowledgeRefs: ['private-id'], equivalent: false },
    };
}
