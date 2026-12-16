'use client';

import { useTranslations } from 'next-intl';

import { ShortcutKeys, useKeyboardShortcuts } from '../keyboard-shortcuts';
import { SettingsRow } from './SettingsRow';

export function ShortcutsPanel() {
    const t = useTranslations('SqlConsole');
    const settings = useTranslations('DoryUI.Settings');
    const { mod, sql } = useKeyboardShortcuts();
    const groups = [
        {
            title: 'Dory',
            shortcuts: [{ label: settings('Shortcuts.ToggleSidebar'), keys: [mod, 'B'] }],
        },
        {
            title: t('Empty.Brand'),
            shortcuts: [...sql, { label: t('Empty.AskAI'), keys: ['/'] }],
        },
        {
            title: t('Results.Table'),
            shortcuts: [
                { label: t('VTable.Search.SubmitAria'), keys: [mod, 'F'] },
                { label: t('VTable.Context.CopyValue'), keys: [mod, 'C'] },
            ],
        },
    ];

    return (
        <div className="space-y-6">
            {groups.map(group => (
                <section key={group.title}>
                    <h2 className="mb-1 text-xs font-medium text-muted-foreground">{group.title}</h2>
                    <div className="divide-y">
                        {group.shortcuts.map(shortcut => (
                            <SettingsRow key={shortcut.label} label={shortcut.label}>
                                <ShortcutKeys keys={shortcut.keys} />
                            </SettingsRow>
                        ))}
                    </div>
                </section>
            ))}
        </div>
    );
}
