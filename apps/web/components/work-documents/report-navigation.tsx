'use client';

import { createContext, useContext, useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQueryStates, type inferParserType } from 'nuqs';

import { automationParsers, reportListParsers, serializeAutomation, serializeReportList } from '@/lib/work-documents/list-state';
import { serializeSharedList, sharedListParsers } from '@/lib/work-documents/shared-list-state';
import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';

type Visits = {
    mine?: inferParserType<typeof reportListParsers>;
    shared?: inferParserType<typeof sharedListParsers>;
    automation?: inferParserType<typeof automationParsers>;
};

const Navigation = createContext<RefObject<Visits> | null>(null);

function VisitsProvider({ children }: { children: ReactNode }) {
    const visits = useRef<Visits>({});
    return <Navigation.Provider value={visits}>{children}</Navigation.Provider>;
}

export function ReportNavigationProvider({ children }: { children: ReactNode }) {
    const org = useOrganizationId();
    const access = useCurrentOrganizationAccess();
    return <VisitsProvider key={JSON.stringify([org, access.data?.userId])}>{children}</VisitsProvider>;
}

const parsers = { ...reportListParsers, ...sharedListParsers, ...automationParsers };

export function useReportNavigation(shared: boolean) {
    const visits = useContext(Navigation);
    const { organization } = useParams<{ organization: string }>();
    const router = useRouter();
    const [state, setState] = useQueryStates(parsers);
    const active = shared ? 'shared' : (state.tab ?? 'mine');

    // The URL owns the visible filters. Only consult the last visit when the user selects a different tab.
    useEffect(() => {
        if (!visits) return;
        const { q, connectionId, archiveState, archived, kind, tab, view, attention, unread } = state;
        if (active === 'mine') visits.current.mine = { q, connectionId, archiveState, archived };
        else if (active === 'shared') visits.current.shared = { kind };
        else visits.current.automation = { tab, view, attention, unread };
    }, [active, visits, state]);

    const select = async (target: string) => {
        if (target === active) return;
        // Finish the previous history entry before a push, including same-route tab changes.
        await setState({});
        const base = '/' + encodeURIComponent(organization) + '/reports';
        const mine = visits?.current.mine;
        const automation = { ...visits?.current.automation, tab: 'automation' as const };
        if (target === 'shared' || shared) {
            if (target === 'shared') router.push(serializeSharedList(base + '/shared', visits?.current.shared ?? {}));
            else router.push(target === 'mine' ? serializeReportList(base, mine ?? {}) : serializeAutomation(base, automation));
            return;
        }
        await setState(
            {
                q: null,
                connectionId: null,
                archiveState: null,
                archived: null,
                kind: null,
                tab: null,
                view: null,
                attention: null,
                unread: null,
                ...(target === 'mine' ? mine : automation),
            },
            { history: 'push' },
        );
    };

    const selectView = async (view: string) => {
        await setState({});
        await setState({ view: view === 'inbox' ? 'inbox' : 'schedules' }, { history: 'push' });
    };

    return { active, select, selectView, state, setState };
}

// Keep the list parameters separate from report versions and SQL workspace parameters.
export function useReportListLink() {
    const [filters] = useQueryStates(reportListParsers);
    return (href: string) => serializeReportList(href, filters);
}
