import { useEffect, useRef, useState } from 'react';
import { AppPage, Button, DataTable, Input, Select, Toolbar, useDory, useDoryContext, useViewQuery, type DataColumn } from '@getdory/app-ui';
import type { AppFilter, AppQuery } from '@getdory/app-sdk';

function Activity({ query }: { query: AppQuery }) {
    const dory = useDory();
    const [counts, setCounts] = useState<number[]>([]);
    useEffect(() => {
        const controller = new AbortController();
        const intervalMs = Math.ceil((query.to - query.from) / 48);
        setCounts([]);
        void dory.data
            .aggregate({ ...query, kind: 'histogram', intervalMs }, { signal: controller.signal })
            .then(result => {
                if (controller.signal.aborted || !('buckets' in result)) return;
                const bins = Array<number>(48).fill(0);
                for (const bucket of result.buckets) {
                    const index = Math.floor((bucket.time - query.from) / intervalMs);
                    bins[Math.max(0, Math.min(47, index))] += bucket.count;
                }
                setCounts(bins);
            })
            .catch(() => {
                if (!controller.signal.aborted) setCounts([]);
            });
        return () => controller.abort();
    }, [dory, query]);

    const total = counts.reduce((sum, n) => sum + n, 0);
    return (
        <section className="activity" aria-label="Events in range">
            <div>
                <strong>{counts.length ? total.toLocaleString() : '—'}</strong> events
            </div>
            <div className="chart">
                {counts.map((count, i) => (
                    <span key={i} title={count + ' events'} style={{ height: (count * 100) / Math.max(1, ...counts) + '%' }} />
                ))}
            </div>
        </section>
    );
}

export default function App() {
    const dory = useDory();
    const context = useDoryContext();
    const restored = useRef(false);
    const [draft, setDraft] = useState('');
    const [keyword, setKeyword] = useState('');
    const [filter, setFilter] = useState<AppFilter>();
    const result = useViewQuery({ keyword: keyword || undefined, filters: filter ? [filter] : undefined, range: '15m', limit: 100 });
    const mapping = result.view?.config;
    const severity = mapping?.severity;

    useEffect(() => {
        if (restored.current) return;
        const controller = new AbortController();
        void dory.storage
            .get({ signal: controller.signal })
            .then(saved => {
                if (controller.signal.aborted || restored.current) return;
                restored.current = true;
                if (typeof saved.keyword === 'string') {
                    setDraft(saved.keyword);
                    setKeyword(saved.keyword);
                }
            })
            .catch(() => {});
        return () => controller.abort();
    }, [dory]);

    function search() {
        if (draft === keyword) result.refresh();
        setKeyword(draft);
        void dory.storage.set({ keyword: draft }).catch(console.error);
    }

    const columns: DataColumn[] = [];
    if (mapping) {
        columns.push({ key: mapping.timeField, title: 'Time' });
        if (severity)
            columns.push({
                key: severity,
                title: 'Level',
                render: value => (
                    <span className="level" data-level={String(value)}>
                        {String(value ?? '—')}
                    </span>
                ),
            });
        if (mapping.service) columns.push({ key: mapping.service, title: 'Service' });
        columns.push({ key: mapping.message, title: 'Message' });
    }
    return (
        <AppPage title="Event Explorer" actions={<small>{context.connectionName} · Last 15 minutes</small>}>
            <Toolbar>
                <Input
                    type="search"
                    placeholder="Search events…"
                    aria-label="Search events"
                    value={draft}
                    onKeyDown={event => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) search();
                    }}
                    onChange={event => {
                        restored.current = true;
                        setDraft(event.target.value);
                    }}
                />
                {severity && (
                    <Select
                        aria-label="Level"
                        value={String(filter?.value ?? '')}
                        onChange={event => {
                            const value = event.target.value;
                            setFilter(value ? { field: [severity], op: 'eq', value } : undefined);
                        }}
                    >
                        <option value="">All levels</option>
                        <option>ERROR</option>
                        <option>WARN</option>
                        <option>INFO</option>
                    </Select>
                )}
                <Button onClick={search}>Search</Button>
            </Toolbar>
            {result.query && context.capabilities.includes('data.aggregate') && <Activity query={result.query} />}
            <DataTable
                rows={result.rows}
                columns={columns}
                loading={result.loading}
                error={result.error}
                retry={result.refresh}
                empty={result.view ? 'No matching events in the last 15 minutes.' : 'Select a table in Dory to create a view.'}
            />
        </AppPage>
    );
}
