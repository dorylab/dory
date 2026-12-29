import { isGuestModel } from '@/lib/ai/guest-model';
import { generateStructuredJson, type StructuredJsonOptions } from '@/lib/ai/structured-output';
import { decision } from './knowledge-definition-review';

export function definitionReviewGenerator({
    responseLanguage,
    ...options
}: Pick<StructuredJsonOptions, 'model' | 'abortSignal' | 'headers' | 'context' | 'captureContent'> & { responseLanguage: string }) {
    const deadline = AbortSignal.timeout(90_000);
    const abortSignal = options.abortSignal ? AbortSignal.any([options.abortSignal, deadline]) : deadline;
    return {
        // The review owns one correction for invalid citations or format. Do not nest another retry loop.
        allowCorrection: !isGuestModel(options.model),
        async generate(instructions: string, prompt: string) {
            const output = await generateStructuredJson({
                ...options,
                abortSignal,
                instructions: [instructions, responseLanguage].join('\n'),
                prompt,
                schema: decision,
                strictText: true,
            });
            return JSON.stringify(output);
        },
    };
}
