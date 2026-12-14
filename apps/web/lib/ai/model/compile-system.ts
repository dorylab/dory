// ai/compile-system.ts

import { getPromptLanguageLine } from '../prompts/tasks/language';
import { translate } from '@dory/i18n/translate';
import { routing } from '@dory/i18n/routing';
import { SystemSpec } from './types/system-spec';

function lines(...chunks: Array<string | undefined | null | false>) {
    return chunks.filter(Boolean).join('\n');
}

export function compileSystemPrompt(spec?: SystemSpec, locale?: string | null): string | undefined {
    if (!spec) return undefined;

    const languageKey =
        spec.language === 'en' ? 'Ai.SystemLanguage.En' : spec.language === 'zh' ? 'Ai.SystemLanguage.Zh' : undefined;
    const langLine = locale ? getPromptLanguageLine(locale) : languageKey ? translate(routing.defaultLocale, languageKey) : undefined;

    const outputLine =
        spec.output.kind === 'json'
            ? lines(
                  'Output format: JSON string only (no Markdown, no code fences, no extra text).',
                  spec.output.strict ? 'Must be strict JSON parseable by JSON.parse.' : undefined,
                  spec.output.schemaHint ? `JSON schema hint: ${spec.output.schemaHint}` : undefined,
              )
            : 'Output format: text. Use Markdown when helpful and include explanations appropriate to the task.';

    const personaLine = spec.persona ? `You are: ${spec.persona}` : undefined;

    const rulesBlock = spec.rules && spec.rules.length ? ['Rules:', ...spec.rules.map(r => `- ${r}`)].join('\n') : undefined;

    const notesBlock = spec.notes && spec.notes.length ? ['Notes:', ...spec.notes.map(r => `- ${r}`)].join('\n') : undefined;

    return lines(personaLine, langLine, outputLine, rulesBlock, notesBlock);
}
