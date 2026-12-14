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
