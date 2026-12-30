'use client';

import { ReactNode, createContext, useContext, useEffect, useState } from 'react';

import { DEFAULT_THEME, THEME_COOKIE, themeClasses, type Theme } from '@/lib/themes';

function setThemeCookie(theme: Theme) {
    const pair = `${THEME_COOKIE}=${encodeURIComponent(theme)}`;
    if (document.cookie.split(';').some(part => part.trim() === pair)) return;

    document.cookie = `${pair}; path=/; max-age=31536000; SameSite=Lax; ${window.location.protocol === 'https:' ? 'Secure;' : ''}`;
}

type ThemeContextType = {
    activeTheme: Theme;
    setActiveTheme: (theme: Theme) => void;
};

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ActiveThemeProvider({ children, initialTheme }: { children: ReactNode; initialTheme?: Theme }) {
    const [activeTheme, setActiveTheme] = useState<Theme>(initialTheme ?? DEFAULT_THEME);

    useEffect(() => {
        setThemeCookie(activeTheme);

        const classes = document.body.classList;
        const next = themeClasses(activeTheme);
        for (const name of Array.from(classes)) {
            if (name.startsWith('theme-') && !next.includes(name)) classes.remove(name);
        }
        classes.add(...next);
    }, [activeTheme]);

    return <ThemeContext.Provider value={{ activeTheme, setActiveTheme }}>{children}</ThemeContext.Provider>;
}

export function useThemeConfig() {
    const context = useContext(ThemeContext);
    if (context === undefined) {
        throw new Error('useThemeConfig must be used within an ActiveThemeProvider');
    }
    return context;
}
