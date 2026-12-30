import type { ChartPalette } from '@dory/shared/types/chat-chart';
import { CHART_COLOR_PRESETS } from '@dory/shared/types/workspace-chart';

// Standalone SVGs have no host stylesheet. Match the default light theme there and in print.
const fallbackColors = ['oklch(54.6% 0.245 262.881)', 'oklch(60% 0.118 184.704)', 'oklch(66.6% 0.179 58.318)', 'oklch(60.6% 0.25 292.717)', 'oklch(64.5% 0.246 16.439)'];

export const chartPrintTokens = fallbackColors.map((color, index) => `--chart-${index + 1}:${color}`).join(';');

const themeColors = [
    ...fallbackColors.map((color, index) => `var(--chart-${index + 1},${color})`),
    // SQL charts can have a sixth series after grouping the five most frequent categories.
    'var(--muted-foreground,#64748b)',
];

export function chartPalette(preset?: ChartPalette, theme?: string) {
    const explicit = CHART_COLOR_PRESETS.find(item => item.value === preset);
    return explicit?.colors[theme === 'dark' ? 'dark' : 'light'] ?? themeColors;
}
