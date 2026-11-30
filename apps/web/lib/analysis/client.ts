import { executeActionClient } from '@/lib/actions/client';
import type { RunAnalysisRequest, RunAnalysisResponse } from '@dory/analysis/types';

export function runAnalysisRequest({ context, trigger, tabId }: RunAnalysisRequest & { tabId?: string }): Promise<RunAnalysisResponse> {
    return executeActionClient('chart.runAnalysis', { ...context, trigger, tabId }, { currentConnectionId: context.connectionId });
}
