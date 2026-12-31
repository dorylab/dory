import type { UIMessageChunk } from 'ai';

/** MCP providers emit their reply separately from tool execution. Prefer the saved answer. */
export function alignChatAnswerStream(loadSavedAnswer: () => Promise<string | null>) {
    let fallback = '';
    let terminal: UIMessageChunk | undefined;
    return new TransformStream<UIMessageChunk, UIMessageChunk>({
        transform(chunk, controller) {
            if (chunk.type === 'text-delta') {
                fallback += chunk.delta;
                return;
            }
            if (chunk.type === 'text-start' || chunk.type === 'text-end') return;
            // The SDK runs onEnd during flush, after it has emitted the finish chunk.
            // Wait for the server to verify receipts before showing an approval message.
            if (chunk.type === 'finish' || chunk.type === 'abort') terminal = chunk;
            else controller.enqueue(chunk);
        },
        async flush(controller) {
            const text = (await loadSavedAnswer()) ?? fallback;
            if (text) {
                const id = 'agent-final-answer';
                controller.enqueue({ type: 'text-start', id });
                controller.enqueue({ type: 'text-delta', id, delta: text });
                controller.enqueue({ type: 'text-end', id });
            }
            if (terminal) controller.enqueue(terminal);
        },
    });
}
