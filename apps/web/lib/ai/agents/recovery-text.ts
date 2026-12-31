import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import type { Locale } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';
import { wrapLanguageModel, type LanguageModel } from 'ai';

const openings = ['<tool_call>', '<tool-call>', '<tool_calls>', '<tool-calls>', '<function='];

// A malformed call may never close. Keep only a possible opening tag between
// deltas, then discard the rest of the step's text without parsing or running it.
function recoveryText(locale: Locale, recovery: boolean, onBlocked?: () => void) {
    let blocked = false;
    let hasText = false;
    let code = false;
    const pending = new Map<string, string>();

    return (id: string, delta: string, end = false) => {
        if (blocked) return '';
        const text = (pending.get(id) ?? '') + delta;
        pending.delete(id);
        const start = text.search(/<(?:tool[_-]calls?[>\s]|function=)/i);
        const before = start < 0 ? text : text.slice(0, start);
        if ((before.match(/`/g)?.length ?? 0) % 2) code = !code;
        // Outside recovery a quoted XML example, a code fence or an explanation is ordinary prose.
        // Buffer only a partial opening tag, never parse text into an executable tool call.
        if (start !== -1 && !code && (recovery || (!hasText && !text.slice(0, start).trim()))) {
            blocked = true;
            onBlocked?.();
            const prefix = text.slice(0, start);
            return prefix + (hasText || prefix.trim() ? '\n\n' : '') + translate(locale, 'Api.Chat.Errors.TextToolCall');
        }
        const last = end ? -1 : text.lastIndexOf('<');
        const suffix = last === -1 ? '' : text.slice(last).toLowerCase();
        if (suffix && openings.some(tag => tag.startsWith(suffix))) pending.set(id, text.slice(last));
        const visible = pending.has(id) ? text.slice(0, last) : text;
        hasText ||= Boolean(visible.trim());
        return visible;
    };
}

/** Filter pseudo-calls before the SDK builds both live deltas and saved assistant messages. */
export function guardRecoveryText(model: LanguageModel, locale: Locale = 'en', recovery = true, onBlocked?: () => void): LanguageModel {
    // The SDK resolves model IDs before calling prepareStep.
    if (typeof model === 'string') return model;
    return wrapLanguageModel({
        model,
        middleware: {
            specificationVersion: 'v4',
            async wrapGenerate({ doGenerate }) {
                const result = await doGenerate();
                const filter = recoveryText(locale, recovery, onBlocked);
                return { ...result, content: result.content.map(part => (part.type === 'text' ? { ...part, text: filter('', part.text, true) } : part)) };
            },
            async wrapStream({ doStream }) {
                const result = await doStream();
                const filter = recoveryText(locale, recovery, onBlocked);
                const stream = result.stream.pipeThrough(
                    new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
                        transform(part, controller) {
                            if (part.type === 'text-delta') {
                                const delta = filter(part.id, part.delta);
                                if (delta) controller.enqueue({ ...part, delta });
                                return;
                            }
                            if (part.type === 'text-end') {
                                const delta = filter(part.id, '', true);
                                if (delta) controller.enqueue({ type: 'text-delta', id: part.id, delta });
                            }
                            controller.enqueue(part);
                        },
                    }),
                );
                return { ...result, stream };
            },
        },
    });
}
