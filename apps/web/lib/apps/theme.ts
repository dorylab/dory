import { parseThemeTokens, THEME_TOKEN_NAMES, type Theme, type ThemeTokens } from '@getdory/app-sdk/theme';

type AppTheme = { theme: Theme; themeTokens: ThemeTokens };

// next-themes sets the mode on html. ActiveThemeProvider applies the palette to body.
// Read the resolved values so apps do not need Dory's Tailwind palette or theme classes.
export function readAppTheme(): AppTheme {
    const style = getComputedStyle(document.body);
    const values = Object.fromEntries(THEME_TOKEN_NAMES.map(name => [name, style.getPropertyValue(name)]));
    return {
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        themeTokens: parseThemeTokens(values) ?? {},
    };
}

export function syncAppTheme(port: MessagePort) {
    let previous: AppTheme | undefined;
    function publish() {
        const next = readAppTheme();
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
    publish();
    return () => {
        observer.disconnect();
        desktop.removeEventListener('change', publish);
    };
}
