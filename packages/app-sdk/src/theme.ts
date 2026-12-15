// The host and SDK use the same public names. Never transfer the rest of the host's CSS properties.
export const THEME_TOKEN_NAMES = [
    '--background',
    '--foreground',
    '--card',
    '--card-foreground',
    '--popover',
    '--popover-foreground',
    '--primary',
    '--primary-foreground',
    '--secondary',
    '--secondary-foreground',
    '--muted',
    '--muted-foreground',
    '--accent',
    '--accent-foreground',
    '--destructive',
    '--destructive-foreground',
    '--border',
    '--input',
    '--ring',
    '--chart-1',
    '--chart-2',
    '--chart-3',
    '--chart-4',
    '--chart-5',
    '--sidebar',
    '--sidebar-foreground',
    '--sidebar-primary',
    '--sidebar-primary-foreground',
    '--sidebar-accent',
    '--sidebar-accent-foreground',
    '--sidebar-border',
    '--sidebar-ring',
    '--surface',
    '--surface-foreground',
    '--code',
    '--code-foreground',
    '--code-highlight',
    '--code-number',
    '--selection',
    '--selection-foreground',
    '--radius',
    '--app-font-size',
] as const;

export type Theme = 'light' | 'dark';
type TokenName = (typeof THEME_TOKEN_NAMES)[number];
export type ThemeTokens = Partial<Record<TokenName, string>>;

// Accept literal values only. CSS.supports alone also accepts arbitrary var() references.
const color = /^(?:#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})|(?:oklch|oklab|lab|lch|rgba?|hsla?|hwb)\([\d .,/%+e-]+\)|transparent|black|white)$/i;
const length = /^(?:0|(?:\d*\.)?\d+(?:px|rem))$/i;

export function parseThemeTokens(input: unknown): ThemeTokens | undefined {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const tokens: ThemeTokens = {};
    for (const name of THEME_TOKEN_NAMES) {
        if (!Object.hasOwn(input, name)) continue;
        const raw = (input as Record<string, unknown>)[name];
        if (typeof raw !== 'string' || raw.length > 128) continue;
        const value = raw.trim();
        const size = name === '--radius' || name === '--app-font-size';
        if (!(size ? length : color).test(value)) continue;
        if (typeof CSS !== 'undefined' && !CSS.supports(size ? 'width' : 'color', value)) continue;
        tokens[name] = value;
    }
    return tokens;
}

export function createThemeBinding() {
    const previous = new Map<TokenName, { value: string; priority: string }>();
    // Each update is a complete palette. Restore any inline overrides that drop out of the new one.
    return (tokens: ThemeTokens) => {
        if (typeof document === 'undefined') return;
        const style = document.documentElement.style;
        for (const name of THEME_TOKEN_NAMES) {
            const value = tokens[name];
            const original = previous.get(name);
            if (value !== undefined) {
                if (!original) previous.set(name, { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) });
                style.setProperty(name, value);
            } else if (original) {
                if (original.value) style.setProperty(name, original.value, original.priority);
                else style.removeProperty(name);
                previous.delete(name);
            }
        }
    };
}
