import type { Locale } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';

export function copilotErrorMessage(error: unknown, locale: Locale) {
    const message = typeof error === 'object' && error !== null && 'message' in error ? error.message : error;
    return typeof message === 'string' && message.trim() ? message : translate(locale, 'ErrorCodes.Unknown');
}
