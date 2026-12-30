'use client';

import { createContext, useContext, useLayoutEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { ReportSnapshotSelection, ReportTableSelection } from '@dory/shared/types/report-snapshot';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { functionalUpdate, type Updater } from '@tanstack/react-table';

type View = { content: WorkDocumentContent; revision: number; selection: ReportSnapshotSelection };
type Scope = { identity: string; view?: View; tables?: ReportTableSelection[]; charts?: ReportSnapshotSelection['charts'] };

const State = createContext<Scope | undefined>(undefined);
const Update = createContext<Dispatch<SetStateAction<Scope>> | undefined>(undefined);

/** Keep selections scoped to one reader. Switching reports must not transfer filters,
 * while presenting must not remount the reader and discard the frozen revision. */
export function SnapshotScope({ identity, children }: { identity: string; children: ReactNode }) {
    const [state, setState] = useState<Scope>({ identity });
    if (state.identity !== identity) setState({ identity });
    return (
        <Update.Provider value={setState}>
            <State.Provider value={state}>{children}</State.Provider>
        </Update.Provider>
    );
}

export function useSnapshotSelection(content: WorkDocumentContent, revision: number): View {
    const scope = useContext(State);
    return useMemo(
        () => ({
            content: scope?.view?.content ?? content,
            revision: scope?.view?.revision ?? revision,
            selection: { ...scope?.view?.selection, tables: scope?.tables, charts: scope?.charts },
        }),
        [content, revision, scope],
    );
}

export function useSnapshotTables() {
    return useContext(State)?.tables;
}

export function useSnapshotSeries(id?: string) {
    const scope = useContext(State);
    const update = useContext(Update);
    if (!id || !update) return;
    return {
        hidden: scope?.charts?.find(item => item.id === id)?.hidden ?? [],
        toggle(key: string) {
            update(previous => {
                const charts = previous.charts?.filter(item => item.id !== id) ?? [];
                const current = previous.charts?.find(item => item.id === id)?.hidden ?? [];
                const hidden = current.includes(key) ? current.filter(item => item !== key) : [...current, key];
                if (hidden.length) charts.push({ id, hidden });
                return { ...previous, charts };
            });
        },
    };
}

export function useSnapshotLayout(content: WorkDocumentContent, revision: number | undefined, selection: ReportSnapshotSelection) {
    const update = useContext(Update);
    const identity = useContext(State)?.identity;
    // The dashboard constructs new arrays every render. Only publish semantic changes.
    const serialized = JSON.stringify(selection);
    useLayoutEffect(() => {
        if (revision === undefined || !update) return;
        update(state => ({ ...state, view: { content, revision, selection: JSON.parse(serialized) } }));
        return () => update(state => ({ ...state, view: undefined }));
    }, [identity, content, revision, serialized, update]);
}

type ViewState = { sorting: ReportTableSelection['sorting']; filter: string; visibility: Record<string, boolean> };
const emptyTable: ViewState = { sorting: [], filter: '', visibility: {} };

/** Control the reader and the sharing dialog from the same state, including
 * inactive tabs. Pagination remains local to the table and is never shared. */
export function useSnapshotTable(id?: string) {
    const scope = useContext(State);
    const update = useContext(Update);
    const [local, setLocal] = useState(emptyTable);
    const current = scope?.tables?.find(table => table.id === id);
    const displayed = (table?: ReportTableSelection): ViewState =>
        table ? { sorting: table.sorting, filter: table.search, visibility: Object.fromEntries(table.hidden.map(name => [name, false])) } : emptyTable;
    const state = useMemo(() => (id && scope ? displayed(current) : local), [id, scope, current, local]);
    function change<K extends keyof ViewState>(key: K, value: Updater<ViewState[K]>) {
        const apply = (state: ViewState) => ({ ...state, [key]: functionalUpdate(value, state[key]) });
        if (!id || !update) return setLocal(apply);
        update(previous => {
            const view = apply(displayed(previous.tables?.find(table => table.id === id)));
            const hidden = Object.keys(view.visibility).filter(key => view.visibility[key] === false);
            const tables = previous.tables?.filter(table => table.id !== id) ?? [];
            if (view.filter || view.sorting.length || hidden.length) tables.push({ id, hidden, search: view.filter, sorting: view.sorting });
            return { ...previous, tables };
        });
    }
    return {
        ...state,
        setSorting: (next: Updater<ViewState['sorting']>) => change('sorting', next),
        setFilter: (next: string) => change('filter', next),
        setVisibility: (next: Updater<ViewState['visibility']>) => change('visibility', next),
    };
}
