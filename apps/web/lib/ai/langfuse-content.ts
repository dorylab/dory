import type { LanguageModelV4Content, LanguageModelV4Prompt, LanguageModelV4StreamPart } from '@ai-sdk/provider';

// Keep the latest turn when system prompts or conversation histories are large.
const limit = 32_768;

function redact(text: string) {
    return text
        .replace(/\b(?:bearer\s+|sk-)[\w.\-+/=]+/gi, '[redacted]')
        .replace(/(\b[\w+.-]+:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
        .replace(
            /(\b(?:authorization|cookie|api[-_ ]?key|(?:access[-_ ]?|refresh[-_ ]?)?token|secret|password|passwd)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
            '$1[redacted]',
        );
}

// Only collect visible text and tool names. Exclude files, provider options,
// reasoning, tool arguments and raw database results.
export function traceInput(prompt: LanguageModelV4Prompt) {
    const messages = [];
    let remaining = limit;
    for (const message of prompt.slice(-100).reverse()) {
        const text =
            typeof message.content === 'string'
                ? message.content
                : message.content
                      .map(part => {
                          if (part.type === 'text') return part.text;
                          if (part.type === 'tool-call' || part.type === 'tool-result') return '[' + part.type + ': ' + part.toolName + ']';
                          if (part.type === 'file') return '[file]';
                          return '';
                      })
                      .join('');
        if (!text) continue;
        const content = redact(text.slice(0, remaining)) + (text.length > remaining ? '…' : '');
        messages.push({ role: message.role, content });
        remaining -= text.length;
        if (remaining <= 0) break;
    }
    return JSON.stringify(messages.reverse());
}

export function traceOutput() {
    let text = '';
    return {
        record(part: LanguageModelV4Content | LanguageModelV4StreamPart) {
            if (text.length >= limit) return;
            const delta = part.type === 'text' ? part.text : part.type === 'text-delta' ? part.delta : part.type === 'tool-call' ? '[tool-call: ' + part.toolName + ']' : '';
            text += delta.slice(0, limit - text.length);
        },
        serialize() {
            // Redact after joining so credentials split across stream chunks are masked too.
            return JSON.stringify({ role: 'assistant', content: redact(text) });
        },
    };
}
