'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import type { WorkReportStage } from '@/lib/server/work-report-rollout';

const DisabledStages = createContext<readonly WorkReportStage[]>([]);

export function WorkReportRollout({ disabled, children }: { disabled: WorkReportStage[]; children: ReactNode }) {
    return <DisabledStages.Provider value={disabled}>{children}</DisabledStages.Provider>;
}

export function useWorkReportStage(stage: WorkReportStage) {
    return !useContext(DisabledStages).includes(stage);
}

export function WorkReportNotice({ path }: { path: string }) {
    const stages = useContext(DisabledStages);
    const t = useTranslations('WorkReportRollout');
    const report = /^\/[^/]+\/reports(?:\/|$)/.test(path);
    const work = /^\/[^/]+\/(?:work|data-agent|agent-runs)(?:\/|$)/.test(path);
    const visible = stages.filter(stage => work || (report && stage !== 'P2'));
    if (!visible.length) return null;
    return (
        <aside role="status" data-testid="work-report-rollout" className="shrink-0 border-b bg-muted/50 px-4 py-2 text-xs leading-relaxed text-muted-foreground">
            {t('notice', { features: visible.map(stage => t(stage)).join(' · ') })}
        </aside>
    );
}
