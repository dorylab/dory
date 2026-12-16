'use client';

import { Fragment, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';

import { Kbd } from '@/registry/new-york-v4/ui/kbd';

const subscribe = () => () => {};

function isMacPlatform() {
    const { userAgentData } = navigator as Navigator & { userAgentData?: { platform?: string } };
    return /mac/i.test(userAgentData?.platform ?? navigator.platform ?? navigator.userAgent);
}

export function useKeyboardShortcuts() {
    const t = useTranslations('SqlConsole.Empty');
    const isMac = useSyncExternalStore(subscribe, isMacPlatform, () => false);
    const mod = isMac ? '⌘' : 'Ctrl';

    return {
        mod,
        sql: [
            { label: t('ActionRunSelection'), keys: [mod, 'Enter'] },
            { label: t('ActionSave'), keys: [mod, 'S'] },
            { label: t('ActionNewTab'), keys: [mod, isMac ? '⌥' : 'Alt', 'L'] },
            { label: t('ActionToggleCopilot'), keys: [mod, 'I'] },
            { label: t('ActionFormat'), keys: [isMac ? '⇧' : 'Shift', mod, 'F'] },
        ],
    };
}

export function ShortcutKeys({ keys }: { keys: string[] }) {
    return (
        <span className="inline-flex items-center gap-1.5">
            {keys.map((key, index) => (
                <Fragment key={key}>
                    {index > 0 && <span className="text-xs text-muted-foreground/60">+</span>}
                    <Kbd>{key}</Kbd>
                </Fragment>
            ))}
        </span>
    );
}
