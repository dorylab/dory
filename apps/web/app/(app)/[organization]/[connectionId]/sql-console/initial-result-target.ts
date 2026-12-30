import type { UITabPayload } from '@dory/shared/types/tabs';

export type SqlWorkspaceInitialResultTarget = {
    tabId: string;
    sessionId: string;
    setIndex: number;
    sql: string | null;
    title: string;
    /** Split report bindings can share a tab but require different queries. */
    strictSql?: boolean;
    chart?: import('@dory/shared/types/workspace-chart').WorkspaceChartSpec;
};

export function resolveInitialResultTargetTabId(tabs: UITabPayload[], sessionIdByTab: Record<string, string>, target: SqlWorkspaceInitialResultTarget): string | null {
    const eligible = (tab: UITabPayload) => tab.tabType === 'sql' && (!target.strictSql || tab.content === target.sql);
    const exactTab = tabs.find(tab => eligible(tab) && tab.tabId === target.tabId);
    if (exactTab) return exactTab.tabId;

    const restoredTab = tabs.find(tab => eligible(tab) && (tab.sessionId === target.sessionId || sessionIdByTab[tab.tabId] === target.sessionId));
    return restoredTab?.tabId ?? null;
}
