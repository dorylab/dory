import { tool, type UIMessage, type UIMessageChunk } from 'ai';
import { z } from 'zod';

const question = z.string().trim().min(1).max(2000);
const inputResult = z.object({ control: z.literal('request_input'), question });

export const requestInput = tool({
    description:
        'Stop and ask the user for missing information required to proceed. Ask one specific question in their language. Never use for optional follow-ups, approvals, secrets or tool failures. Call alone.',
    inputSchema: z.object({ question }),
    execute: async ({ question }) => ({ control: 'request_input' as const, question }),
});

// Local CLI providers do not call host SDK tools. Require an explicit heading on
// the current reply; do not infer intent from punctuation or historical text.
export function inputQuestion(message: UIMessage, local: boolean) {
    const last = message.parts.at(-1);
    if (local) {
        if (last?.type !== 'text') return;
        return question.safeParse(/^\*\*Needs input\*\*[ \t]*\r?\n([\s\S]+)$/.exec(last.text.trim())?.[1]).data;
    }
    if ((last?.type === 'tool-requestInput' || (last?.type === 'dynamic-tool' && last.toolName === 'requestInput')) && last.state === 'output-available') {
        return inputResult.safeParse(last.output).data?.question;
    }
}

// Show the question as a normal assistant reply, just like its persisted form.
export function inputQuestionStream() {
    const calls = new Set<string>();
    return new TransformStream<UIMessageChunk, UIMessageChunk>({
        transform(chunk, controller) {
            if ('toolName' in chunk && chunk.toolName === 'requestInput' && 'toolCallId' in chunk) calls.add(chunk.toolCallId);
            if ('toolCallId' in chunk && calls.has(chunk.toolCallId)) {
                if (chunk.type === 'tool-output-available') {
                    const result = inputResult.safeParse(chunk.output);
                    if (result.success) {
                        const id = chunk.toolCallId;
                        controller.enqueue({ type: 'text-start', id });
                        controller.enqueue({ type: 'text-delta', id, delta: result.data.question });
                        controller.enqueue({ type: 'text-end', id });
                    }
                }
                return;
            }
            controller.enqueue(chunk);
        },
    });
}
