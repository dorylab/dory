import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ScanEye } from 'lucide-react';
import {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { type DisplayMode, modes } from './model';

function readModes(key: string | undefined) {
    const map = new Map<string, DisplayMode>();
    if (!key || typeof window === 'undefined') return map;
    try {
        for (const [column, mode] of JSON.parse(localStorage.getItem(key) ?? '[]')) {
            if (typeof column === 'string' && modes.includes(mode)) map.set(column, mode);
        }
    } catch {
        /* Ignore unavailable storage or obsolete preferences. */
    }
    return map;
}

export function useDisplayModes(storageKey?: string) {
    const key = storageKey && storageKey !== 'unknown' ? storageKey + ':displayModes' : undefined;
    const [state, setState] = useState(() => ({ key, values: readModes(key) }));
    if (state.key !== key) setState({ key, values: readModes(key) });
    return {
        displayModes: state.values,
        setMode(column: string, mode: DisplayMode) {
            const values = new Map(state.values);
            if (mode === 'auto') values.delete(column);
            else values.set(column, mode);
            setState({ key, values });
            if (key)
                try {
                    localStorage.setItem(key, JSON.stringify([...values]));
                } catch {
                    /* Keep in memory. */
                }
        },
    };
}

export function DisplayMenu({ column, mode, onChange }: { column: string; mode: DisplayMode; onChange: (mode: DisplayMode) => void }) {
    const t = useTranslations('SqlConsole.VTable.Display');
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <button
                        type="button"
                        aria-label={t('Title') + ' · ' + column}
                        title={t('Title') + ' · ' + t(mode)}
                        className={mode === 'auto' ? 'p-1 text-muted-foreground hover:text-foreground' : 'p-1 text-primary'}
                    />
                }
            >
                <ScanEye size={14} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" onKeyDown={e => e.stopPropagation()}>
                <DropdownMenuRadioGroup value={mode} onValueChange={value => onChange(value as DisplayMode)}>
                    <DropdownMenuLabel>{t('Title')}</DropdownMenuLabel>
                    {modes.map(item => (
                        <div key={item}>
                            {item === 'vector' && <DropdownMenuSeparator />}
                            <DropdownMenuRadioItem value={item} title={item === 'variant' ? t('VariantHint') : undefined}>
                                {t(item)}
                            </DropdownMenuRadioItem>
                        </div>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
