'use client';

import { Fragment } from 'react';
import { useTranslations } from 'next-intl';

import { themeGroups } from '@/lib/themes';
import { useThemeConfig } from '@/components/active-theme';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

export function ThemeSelector({ compact = false }: { compact?: boolean }) {
    const { activeTheme, setActiveTheme } = useThemeConfig();
    const t = useTranslations('DoryUI.Settings');

    return (
        <Select value={activeTheme} onValueChange={value => value !== null && setActiveTheme(value)}>
            <SelectTrigger id="theme-selector" aria-label={t('Appearance.ThemeLabel')} className={compact ? 'h-8 w-[180px] justify-between' : 'justify-start'}>
                <SelectValue className="min-w-0 flex-1" placeholder={t('ColorTheme.Placeholder')} />
                {activeTheme.endsWith('-scaled') && activeTheme !== 'mono-scaled' && <span className="text-xs text-muted-foreground">{t('ColorTheme.Groups.Scaled')}</span>}
            </SelectTrigger>
            <SelectContent align="end">
                {themeGroups.map(({ name, items }, index) => (
                    <Fragment key={name}>
                        {index > 0 && <SelectSeparator />}
                        <SelectGroup>
                            <SelectLabel>{t(`ColorTheme.Groups.${name}`)}</SelectLabel>
                            {items.map(({ value, color }) => (
                                <SelectItem key={value} value={value}>
                                    <span aria-hidden="true" className={`theme-${value} size-2.5 shrink-0 rounded-full bg-primary`} />
                                    <span className="truncate">{t(`ColorTheme.Options.${color}`)}</span>
                                </SelectItem>
                            ))}
                        </SelectGroup>
                    </Fragment>
                ))}
            </SelectContent>
        </Select>
    );
}
