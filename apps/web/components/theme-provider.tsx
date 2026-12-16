'use client';

import type { ComponentProps } from 'react';
import { usePathname } from 'next/navigation';
import { ThemeProvider as NextThemesProvider } from 'next-themes';

export function ThemeProvider({ forcedTheme, ...props }: ComponentProps<typeof NextThemesProvider>) {
    const pathname = usePathname();
    return <NextThemesProvider {...props} forcedTheme={pathname === '/welcome' ? 'light' : forcedTheme} />;
}
