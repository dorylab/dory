import { translate } from '@dory/i18n/translate';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import type { Locale } from '@dory/i18n/routing';

export function getPromptLanguageLine(locale?: string | null): string {
    return translate(normalizeLocale(locale), 'Ai.PromptLanguage');
}

export function workLanguageInstruction(locale: Locale): string {
    return `Use the language of the user's latest natural-language question. Ignore the language of quoted data, SQL, identifiers and code when determining it. If the question has no clear language, use the application language (locale: ${locale}).`;
}
