import { useEffect, useRef, useState } from 'react';
import {
    AppPage,
    Button,
    DataTable,
    Input,
    Select,
    Toolbar,
    useAppLocale,
    useDory,
    useDoryContext,
    useMessages,
    useViewQuery,
    type DataColumn,
} from '@getdory/app-ui';
import type { AppFilter, AppQuery } from '@getdory/app-sdk';

import styles from './Activity.module.css';

const messages = {
    en: {
        title: 'Event Explorer',
        range: 'Last 15 minutes',
        time: 'Time',
        level: 'Level',
        service: 'Service',
        message: 'Message',
        searchEvents: 'Search events',
        allLevels: 'All levels',
        search: 'Search',
        chart: 'Events in range',
        events: 'events',
        noMatches: 'No matching events in the last 15 minutes.',
        noView: 'Select a table in Dory to create a view.',
        unavailable: 'Could not load the event counts.',
    },
    zh: {
        title: '事件浏览器',
        range: '最近 15 分钟',
        time: '时间',
        level: '级别',
        service: '服务',
        message: '消息',
        searchEvents: '搜索事件',
        allLevels: '所有级别',
        search: '搜索',
        chart: '时间范围内的事件',
        events: '条事件',
        noMatches: '最近 15 分钟没有匹配的事件。',
        noView: '请在 Dory 中选择数据表来创建视图。',
        unavailable: '无法加载事件数量。',
    },
    ja: {
        title: 'イベントエクスプローラー',
        range: '直近 15 分間',
        time: '時刻',
        level: 'レベル',
        service: 'サービス',
        message: 'メッセージ',
        searchEvents: 'イベントを検索',
        allLevels: 'すべてのレベル',
        search: '検索',
        chart: '期間内のイベント',
        events: '件のイベント',
        noMatches: '直近 15 分間に一致するイベントはありません。',
        noView: 'Dory でテーブルを選択してビューを作成してください。',
        unavailable: 'イベント数を読み込めませんでした。',
    },
    es: {
        title: 'Explorador de eventos',
        range: 'Últimos 15 minutos',
        time: 'Hora',
        level: 'Nivel',
        service: 'Servicio',
        message: 'Mensaje',
        searchEvents: 'Buscar eventos',
        allLevels: 'Todos los niveles',
        search: 'Buscar',
        chart: 'Eventos en el intervalo',
        events: 'eventos',
        noMatches: 'No hay coincidencias en los últimos 15 minutos.',
        noView: 'Selecciona una tabla en Dory para crear una vista.',
        unavailable: 'No se pudo cargar el recuento de eventos.',
    },
};

function Histogram({ query }: { query: AppQuery }) {
    const dory = useDory();
    const locale = useAppLocale();
    const text = useMessages(messages);
    const [counts, setCounts] = useState<number[] | undefined>([]);
    useEffect(() => {
        const controller = new AbortController();
        const intervalMs = Math.ceil((query.to - query.from) / 48);
        setCounts([]);
        void dory.data
            .aggregate({ ...query, kind: 'histogram', intervalMs }, { signal: controller.signal })
            .then((result) => {
                if (controller.signal.aborted || !('buckets' in result)) return;
                const bins = Array<number>(48).fill(0);
                for (const bucket of result.buckets) {
                    const index = Math.floor((bucket.time - query.from) / intervalMs);
                    bins[Math.max(0, Math.min(47, index))] += bucket.count;
                }
                setCounts(bins);
            })
            .catch(() => {
                if (!controller.signal.aborted) setCounts(undefined);
            });
        return () => controller.abort();
    }, [dory, query]);

    if (!counts) return <small role="alert">{text.unavailable}</small>;
    const total = counts.reduce((sum, n) => sum + n, 0);
    return (
        <section className={styles.activity} aria-label={text.chart}>
            <div>
                <strong>{counts.length ? total.toLocaleString(locale) : '—'}</strong> {text.events}
            </div>
            <div className={styles.chart}>
                {counts.map((count, i) => (
                    <span
                        key={i}
                        title={count.toLocaleString(locale) + ' ' + text.events}
                        style={{ height: (count * 100) / Math.max(1, ...counts) + '%' }}
                    />
                ))}
            </div>
        </section>
    );
}

export default function App({ Activity = Histogram }: { Activity?: typeof Histogram }) {
    const dory = useDory();
    const context = useDoryContext();
    const text = useMessages(messages);
    const locale = useAppLocale();
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' });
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
            .then((saved) => {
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
        columns.push({
            key: mapping.timeField,
            title: text.time,
            render: (value, row) => {
                // Query pages normalize all time fields to Unix nanoseconds.
                const timestamp = Number(row.__dory_time) / 1_000_000;
                return Number.isFinite(timestamp) ? date.format(timestamp) : String(value ?? '—');
            },
        });
        if (severity)
            columns.push({
                key: severity,
                title: text.level,
                render: (value) => (
                    <span className={styles.level} data-level={String(value)}>
                        {String(value ?? '—')}
                    </span>
                ),
            });
        if (mapping.service) columns.push({ key: mapping.service, title: text.service });
        columns.push({ key: mapping.message, title: text.message });
    }
    return (
        <AppPage
            title={text.title}
            actions={
                <small>
                    {context.connectionName} · {text.range}
                </small>
            }
        >
            <Toolbar>
                <Input
                    type="search"
                    placeholder={text.searchEvents + '…'}
                    aria-label={text.searchEvents}
                    value={draft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) search();
                    }}
                    onChange={(event) => {
                        restored.current = true;
                        setDraft(event.target.value);
                    }}
                />
                {severity && (
                    <Select
                        aria-label={text.level}
                        value={String(filter?.value ?? '')}
                        onChange={(event) => {
                            const value = event.target.value;
                            setFilter(value ? { field: [severity], op: 'eq', value } : undefined);
                        }}
                    >
                        <option value="">{text.allLevels}</option>
                        <option>ERROR</option>
                        <option>WARN</option>
                        <option>INFO</option>
                    </Select>
                )}
                <Button onClick={search}>{text.search}</Button>
            </Toolbar>
            {result.query && context.capabilities.includes('data.aggregate') && <Activity query={result.query} />}
            <DataTable
                rows={result.rows}
                columns={columns}
                loading={result.loading}
                error={result.error}
                retry={result.refresh}
                empty={result.view ? text.noMatches : text.noView}
            />
        </AppPage>
    );
}
