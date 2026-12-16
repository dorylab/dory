'use client';

import { useAiAvailability, useAutomaticAi } from '@/lib/client/ai-availability';
import { WORK_MODEL_UNAVAILABLE } from '@/lib/work-documents/model-selection';
import { useCallback } from 'react';
import { SQLTab } from '@dory/shared/types/tabs';
import { shouldAutoNameTab } from '../utils';
import { UpdateTab } from '../types';
import { executeActionClient } from '@/lib/actions/client';
import { useTranslations } from 'next-intl';

export function useSqlAiTabTitle(activeDatabase: string | null | undefined, updateTab: UpdateTab) {
    const t = useTranslations('SqlConsole');
    const enabled = useAutomaticAi();
    const { confirm: confirmAi, handleError } = useAiAvailability();
    const requestAITabTitle = useCallback(
        async (tab: SQLTab, options?: { force?: boolean; sqlTextOverride?: string }) => {
            if (!tab || tab.tabType !== 'sql') return;

            const sqlText = (options?.sqlTextOverride ?? tab.content ?? '').trim();
            if (!sqlText || (options?.force ? !(await confirmAi({ toast: true })) : !enabled)) return;
            if (!options?.force && !shouldAutoNameTab(tab, { defaultNames: [t('Tabs.NewQuery'), t('Tabs.UntitledQuery')] })) return;

            try {
                const data = await executeActionClient<{ title?: string | null; missingModel?: boolean }>('ai.tabTitle', {
                    sql: sqlText,
                    database: activeDatabase ?? null,
                });
                if (options?.force && data.missingModel) {
                    handleError(WORK_MODEL_UNAVAILABLE, { toast: true });
                    return;
                }
                const title = data.title?.trim();
                if (!title) return;

                await updateTab(tab.tabId, {
                    tabName: title,
                });
            } catch (error) {
                if (options?.force && handleError(error, { toast: true })) return;
                console.error('[requestAITabTitle] error:', error);
            }
        },
        [enabled, confirmAi, handleError, activeDatabase, updateTab, t],
    );

    const manualRenameTab = useCallback((tab: SQLTab) => requestAITabTitle(tab, { force: true }), [requestAITabTitle]);

    return { requestAITabTitle, manualRenameTab };
}
