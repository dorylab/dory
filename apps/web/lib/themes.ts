export const THEME_COOKIE = 'active_theme';
export const DEFAULT_THEME = 'blue';

const palettes = ['default', 'blue', 'green', 'amber', 'liquid'] as const;

export const themeGroups = [
    { name: 'Default', items: palettes.map(color => ({ color, value: color })) },
    { name: 'Scaled', items: palettes.map(color => ({ color, value: `${color}-scaled` as const })) },
    { name: 'Monospaced', items: [{ color: 'mono', value: 'mono-scaled' }] },
] as const;

export type Theme = (typeof themeGroups)[number]['items'][number]['value'];

export function resolveTheme(value: string | null | undefined): Theme {
    for (const group of themeGroups) {
        for (const item of group.items) {
            if (item.value === value) return item.value;
        }
    }
    return DEFAULT_THEME;
}

export function themeClasses(theme: Theme) {
    return theme.endsWith('-scaled') ? [`theme-${theme}`, 'theme-scaled'] : [`theme-${theme}`];
}
