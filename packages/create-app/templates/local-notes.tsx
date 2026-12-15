import { useEffect, useState } from 'react';
import { AppPage, Button, DataTable, Select, Toolbar, useDory } from '@getdory/app-ui';
import type { ScanResult } from '@getdory/app-sdk';

export default function App() {
    const dory = useDory();
    const [table, setTable] = useState<string>();
    const [offset, setOffset] = useState(0);
    const [page, setPage] = useState<ScanResult>();
    const [pinned, setPinned] = useState<number>();
    const [error, setError] = useState<Error>();
    useEffect(() => {
        if (table) return;
        const controller = new AbortController();
        void dory.storage
            .get({ signal: controller.signal })
            .then(saved => {
                if (!controller.signal.aborted) setTable(saved.table === 'pinned' ? 'pinned' : 'notes');
            })
            .catch(() => {
                if (!controller.signal.aborted) setTable('notes');
            });
        return () => controller.abort();
    }, [dory, table]);
    useEffect(() => {
        if (!table) return;
        const controller = new AbortController();
        const { signal } = controller;
        setPage(undefined);
        setError(undefined);
        void Promise.all([dory.data.scan({ table, offset, limit: 50 }, { signal }), dory.driver.invoke<number>('countPinned', {}, { signal })])
            .then(([records, count]) => {
                if (signal.aborted) return;
                setPage(records);
                setPinned(count);
                return dory.storage.set({ table }, { signal });
            })
            .catch(reason => {
                if (!signal.aborted) setError(reason);
            });
        return () => controller.abort();
    }, [dory, table, offset]);
    return (
        <AppPage title="Local Notes" actions={<small>{pinned ?? '—'} pinned notes</small>}>
            <Toolbar>
                <Select
                    aria-label="Table"
                    disabled={!table}
                    value={table ?? 'notes'}
                    onChange={event => {
                        setOffset(0);
                        setTable(event.target.value);
                    }}
                >
                    <option value="notes">All notes</option>
                    <option value="pinned">Pinned</option>
                </Select>
                <Button variant="outline" disabled={!table} onClick={() => void dory.workspace.openView({ view: 'dory.explorer', params: { table: table ?? 'notes' } })}>
                    Open Explorer
                </Button>
            </Toolbar>
            <DataTable rows={page?.rows ?? []} loading={!page} error={error} />
            {page && (
                <Toolbar>
                    <small>
                        Rows {offset + 1}–{page.nextOffset} of {page.total}
                    </small>
                    <Button variant="outline" disabled={!offset} onClick={() => setOffset(offset - 50)}>
                        Previous
                    </Button>
                    <Button disabled={!page.hasMore} onClick={() => setOffset(page.nextOffset)}>
                        Next
                    </Button>
                </Toolbar>
            )}
        </AppPage>
    );
}
