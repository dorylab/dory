import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { modelErrorDetails } from '../model-errors';

// After the SSE headers have been sent, HTTP status is fixed. Deliver failures as SDK error events.
export function safeModelStream(source: ReadableStream<LanguageModelV4StreamPart>) {
    const reader = source.getReader();
    return new ReadableStream<LanguageModelV4StreamPart>({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) controller.close();
                else controller.enqueue(value.type === 'error' ? { type: 'error', error: modelErrorDetails(value.error) } : value);
            } catch (error) {
                controller.enqueue({ type: 'error', error: modelErrorDetails(error) });
                controller.close();
            }
        },
        cancel(reason) {
            return reader.cancel(reason);
        },
    });
}
