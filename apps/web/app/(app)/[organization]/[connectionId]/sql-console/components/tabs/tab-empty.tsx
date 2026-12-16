'use client';

import { Fragment } from 'react';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { ShortcutKeys, useKeyboardShortcuts } from '@/app/(app)/components/keyboard-shortcuts';
import { Button } from '@/registry/new-york-v4/ui/button';

export default function SQLTabEmpty(props: { addTab: () => void; disabled?: boolean }) {
    const { addTab, disabled = false } = props;
    const t = useTranslations('SqlConsole');
    const { sql } = useKeyboardShortcuts();

    return (
        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
            <div className="mb-6 text-5xl font-semibold tracking-wide">{t('Empty.Brand')}</div>
            <div className="mx-auto mb-6 grid w-fit gap-2 text-sm sm:grid-cols-[max-content_1fr] sm:items-center sm:gap-x-4">
                {sql.map(shortcut => (
                    <Fragment key={shortcut.label}>
                        <span className="text-center sm:justify-self-end sm:text-right">{shortcut.label}</span>
                        <div className="justify-self-center sm:justify-self-start">
                            <ShortcutKeys keys={shortcut.keys} />
                        </div>
                    </Fragment>
                ))}
            </div>
            <div className="flex flex-col items-center gap-3">
                <Button onClick={addTab} disabled={disabled}>
                    <Plus className="mr-2 h-4 w-4" />
                    {t('Empty.NewConsole')}
                </Button>
            </div>
        </div>
    );
}
