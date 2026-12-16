// Work needs function tools. GPT-6 models require Responses for tools with reasoning.
export function needsOpenAIResponses(model: string): boolean {
    return /^(?:openai\/)?gpt-6(?:[.-]|$)/i.test(model);
}

export function normalizeOpenAIBaseURL(url: string) {
    return url
        .trim()
        .replace(/\/+$/, '')
        .replace(/\/(?:chat\/completions|responses)$/i, '');
}

export function isOpenAIReasoningModel(model: string) {
    return /^(?:openai\/)?o(?:3|4)(?:-|$)/i.test(model);
}

// Unified sends max_tokens even when the upstream expects a completion budget.
export function normalizeReasoningRequest(body: Record<string, unknown>) {
    if (typeof body.model !== 'string') return body;
    const oSeries = isOpenAIReasoningModel(body.model);
    if (!oSeries && !/^(?:openai\/)?gpt-5(?:[.-]|$)/i.test(body.model)) return body;

    const request = { ...body };
    if (request.max_tokens != null) request.max_completion_tokens ??= request.max_tokens;
    delete request.max_tokens;
    if (!oSeries) return request;
    delete request.temperature;
    delete request.top_p;
    delete request.presence_penalty;
    delete request.frequency_penalty;
    return request;
}
