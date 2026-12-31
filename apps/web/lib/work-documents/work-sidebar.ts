import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkProject } from '@dory/shared/types/work-project';

import { searchWorks } from './work-summary';

const previewSize = 5;

export function sidebarPreview<T>(items: T[], expanded: boolean, keep: (item: T) => boolean) {
    const preview = items.filter((item, index) => index < previewSize || keep(item));
    return { items: expanded ? items : preview, canToggle: preview.length < items.length };
}

function pinsFirst(a: { pinnedAt?: string | null }, b: { pinnedAt?: string | null }) {
    return (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '');
}

export function workSidebarLists(projects: WorkProject[], works: AgentWorkSummary[], query: string, scope?: WorkProject, recentIds?: string[], olderMatches?: AgentWorkSummary[]) {
    const searching = Boolean(query || scope);
    const byProject = new Map<string | null, AgentWorkSummary[]>();
    const pinned: AgentWorkSummary[] = [];
    const byId = new Map(works.map(work => [work.id, work]));
    for (const match of olderMatches ?? []) if (!byId.has(match.id)) byId.set(match.id, match);
    for (const work of byId.values()) {
        if (scope && work.projectId !== scope.id) continue;
        const id = work.projectId ?? null;
        const members = byProject.get(id) ?? [];
        members.push(work);
        byProject.set(id, members);
        if (work.pinnedAt && !searching) pinned.push(work);
    }

    // Recents follows the server activity order. During search each work belongs to just one group.
    const rows = (members: AgentWorkSummary[], term: string) => searchWorks(searching ? members.sort(pinsFirst) : members.filter(work => !work.pinnedAt), term);
    const groups = (scope ? [scope] : [...projects].sort(pinsFirst)).flatMap(project => {
        const members = byProject.get(project.id) ?? [];
        const nameMatch = !scope && project.name.toLocaleLowerCase().includes(query);
        const matches = rows(members, nameMatch ? '' : query);
        if (query && !nameMatch && !matches.length) return [];
        return [{ project, rows: matches, empty: !members.length, running: members.some(work => work.status === 'running') }];
    });
    return {
        pinned: searchWorks(pinned.sort(pinsFirst), ''),
        groups,
        recents: searching ? rows(byProject.get(null) ?? [], query) : searchWorks(recentIds?.flatMap(id => byId.get(id) ?? []) ?? works, ''),
    };
}
