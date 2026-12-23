'use client';

import { loader, type EditorProps } from '@monaco-editor/react';
import dynamic from 'next/dynamic';
import { loadSqlMonaco } from '@/app/(app)/[organization]/[connectionId]/sql-console/components/sql-editor/monaco-loader';
import { useTheme } from 'next-themes';

import { vsPlusTheme } from './theme';

const Editor = dynamic(
    async () => {
        loader.config({ monaco: await loadSqlMonaco() });
        return (await import('@monaco-editor/react')).Editor;
    },
    { ssr: false },
);

export default function MonacoEditor({ language = 'mysql', beforeMount, theme, ...props }: EditorProps) {
    const { resolvedTheme } = useTheme();

    return (
        <Editor
            {...props}
            options={{ editContext: false, ...props.options }}
            language={language}
            theme={theme ?? (resolvedTheme === 'dark' ? 'github-dark' : 'github-light')}
            beforeMount={monaco => {
                monaco.editor.defineTheme('github-dark', vsPlusTheme.darkThemeData);
                monaco.editor.defineTheme('github-light', vsPlusTheme.lightThemeData);
                beforeMount?.(monaco);
            }}
        />
    );
}
