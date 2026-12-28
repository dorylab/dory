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

export function workSidebarLists(projects: WorkProject[], works: AgentWorkSummary[], query: string, scope?: WorkProject) {
    const searching = Boolean(query || scope);
    const byProject = new Map<string | null, AgentWorkSummary[]>();
    const pinned: AgentWorkSummary[] = [];
    for (const work of works) {
        if (scope && work.projectId !== scope.id) continue;
        const id = work.projectId ?? null;
        const members = byProject.get(id) ?? [];
        members.push(work);
        byProject.set(id, members);
        if (work.pinnedAt && !searching) pinned.push(work);
    }

    // Pinned works have one shortcut at the top. Search shows them in their original project.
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
        ungrouped: rows(byProject.get(null) ?? [], query),
    };
}
