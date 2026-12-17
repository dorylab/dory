'use client';
import { useMemo, useEffect, useCallback } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { type Layout, useGroupRef } from 'react-resizable-panels';
import { resolveSqlEditorResultLayout, sqlEditorSettingsAtom } from '@/shared/stores/sql-editor-settings.store';
import { sqlEditorResultLayoutByScopeAtom } from '../sql-console.store';

const DEFAULT_EDITOR_RESULT_LAYOUT = [20, 80] as const;
const LEGACY_DEFAULT_EDITOR_RESULT_LAYOUT = [25, 75] as const;
const MIN_EDITOR_PANEL_SIZE = 15;
const MIN_RESULT_PANEL_SIZE = 20;

function normalizeEditorResultLayout(layout: readonly number[] | undefined): [number, number] {
    if (!Array.isArray(layout) || layout.length < 2) return [...DEFAULT_EDITOR_RESULT_LAYOUT];

    const editor = Number(layout[0]);
    const result = Number(layout[1]);
    const total = editor + result;
    if (!Number.isFinite(editor) || !Number.isFinite(result) || total <= 0) {
        return [...DEFAULT_EDITOR_RESULT_LAYOUT];
    }

    const normalizedEditor = (editor / total) * 100;
    if (Math.abs(normalizedEditor - LEGACY_DEFAULT_EDITOR_RESULT_LAYOUT[0]) < 0.5) {
        return [...DEFAULT_EDITOR_RESULT_LAYOUT];
    }

    const clampedEditor = Math.max(MIN_EDITOR_PANEL_SIZE, Math.min(100 - MIN_RESULT_PANEL_SIZE, normalizedEditor));
    return [clampedEditor, 100 - clampedEditor];
}

export function buildEditorResultLayoutScopeKey(params: { tabId?: string | null; connectionId?: string | null; workId?: string | null }) {
    if (params.workId && params.tabId) return `work:${params.workId}:tab:${params.tabId}`;
    if (params.tabId) return `tab:${params.tabId}`;
    if (params.connectionId) return `connection:${params.connectionId}`;
    return 'global';
}

export function useSqlEditorLayout(editorResultLayoutScopeKey: string) {
    const editorResultGroupRef = useGroupRef();
    const editorSettings = useAtomValue(sqlEditorSettingsAtom);
    const [editorResultLayouts, setEditorResultLayouts] = useAtom(sqlEditorResultLayoutByScopeAtom);
    const editorResultLayout = useMemo(
        () => normalizeEditorResultLayout(resolveSqlEditorResultLayout(editorResultLayouts[editorResultLayoutScopeKey], editorSettings)),
        [editorResultLayoutScopeKey, editorResultLayouts, editorSettings],
    );
    const editorResultDefaultLayout = useMemo(
        () => ({
            'editor-panel': editorResultLayout[0],
            'result-panel': editorResultLayout[1],
        }),
        [editorResultLayout],
    );
    useEffect(() => {
        editorResultGroupRef.current?.setLayout(editorResultDefaultLayout);
    }, [editorResultDefaultLayout, editorResultGroupRef]);
    const handleEditorResultLayoutChanged = useCallback(
        (layout: Layout) => {
            const next = normalizeEditorResultLayout([layout['editor-panel'], layout['result-panel']]);
            setEditorResultLayouts(prev => {
                const current = prev[editorResultLayoutScopeKey];
                if (current && Math.abs(current[0] - next[0]) < 0.1 && Math.abs(current[1] - next[1]) < 0.1) {
                    return prev;
                }
                return {
                    ...prev,
                    [editorResultLayoutScopeKey]: next,
                };
            });
        },
        [editorResultLayoutScopeKey, setEditorResultLayouts],
    );
    return { groupRef: editorResultGroupRef, defaultLayout: editorResultDefaultLayout, onLayoutChanged: handleEditorResultLayoutChanged };
}
