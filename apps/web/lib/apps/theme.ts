import { parseThemeTokens, THEME_TOKEN_NAMES, type Theme, type ThemeTokens } from '@getdory/app-sdk/theme';
import type { Store } from 'jotai/vanilla/store';
import { buildSqlEditorOptions, sqlEditorSettingsAtom } from '@/shared/stores/sql-editor-settings.store';

type AppTheme = { theme: Theme; themeTokens: ThemeTokens };

// Tailwind leaves unitless line heights as calc(a / b) on its custom properties.
// Only send the resolved number. The frame never evaluates host CSS expressions.
function lineHeight(raw: string) {
    const fraction = /^calc\(([\d.]+)\s*\/\s*([\d.]+)\)$/.exec(raw.trim());
    return fraction ? String(Number(fraction[1]) / Number(fraction[2])) : raw;
}

// next/font names can include a build hash. App UI bundles the same faces locally.
function fontFamily(raw: string) {
    return raw.replace(/__(fontSans|fontMono|fontInter)(_Fallback)?_[a-f0-9]+/gi, (_, name, fallback) => name + (fallback ? ' Fallback' : ''));
}

// Custom properties retain color-mix() even after var() substitution. Let the
// browser resolve the color without inserting probes or forcing page layout.
// The SDK still validates the resulting literal against its public allowlist.
let colorContext: CanvasRenderingContext2D | null | undefined;
function resolveMix(value: string) {
    if (!value.startsWith('color-mix(') || /(?:var|env|attr|url)\(/i.test(value) || typeof CSS === 'undefined' || !CSS.supports('color', value)) return value;
    if (colorContext === undefined) colorContext = document.createElement('canvas').getContext('2d');
    if (!colorContext) return value;
    colorContext.fillStyle = value;
    return colorContext.fillStyle;
}

// next-themes sets the mode on html. ActiveThemeProvider applies the palette to body.
export function readAppTheme(store: Store): AppTheme {
    const style = getComputedStyle(document.body);
    const values: Record<string, string> = {};
    for (const name of THEME_TOKEN_NAMES) {
        const raw = style.getPropertyValue(name).trim();
        values[name] = name.endsWith('--line-height') ? lineHeight(raw) : resolveMix(raw);
    }
    values['--app-font-size'] = getComputedStyle(document.documentElement).fontSize;
    values['--app-font-weight'] = style.fontWeight;
    values['--app-line-height'] = String(parseFloat(style.lineHeight) / parseFloat(style.fontSize));
    values['--font-synthesis-weight'] = style.getPropertyValue('font-synthesis-weight');
    values['--font-sans'] = fontFamily(style.fontFamily);
    values['--font-mono'] = fontFamily(values['--font-mono']);
    values['--control-spacing'] ||= values['--spacing'];
    const editor = buildSqlEditorOptions(store.get(sqlEditorSettingsAtom));
    values['--editor-font-family'] = editor.fontFamily;
    values['--editor-font-size'] = editor.fontSize + 'px';
    if (editor.lineHeight) values['--editor-line-height'] = editor.lineHeight + 'px';
    return {
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        themeTokens: parseThemeTokens(values) ?? {},
    };
}

export function syncAppTheme(port: MessagePort, store: Store) {
    let previous: AppTheme | undefined;
    function publish() {
        const next = readAppTheme(store);
        if (previous?.theme === next.theme && THEME_TOKEN_NAMES.every(name => previous?.themeTokens[name] === next.themeTokens[name])) return;
        previous = next;
        port.postMessage({ type: 'theme', ...next });
    }

    const observer = new MutationObserver(publish);
    for (const root of [document.documentElement, document.body]) {
        observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    // Scaled themes adjust the radius at the desktop breakpoint.
    const desktop = matchMedia('(min-width: 1024px)');
    desktop.addEventListener('change', publish);
    const unsubscribe = store.sub(sqlEditorSettingsAtom, publish);
    publish();
    return () => {
        unsubscribe();
        observer.disconnect();
        desktop.removeEventListener('change', publish);
    };
}
