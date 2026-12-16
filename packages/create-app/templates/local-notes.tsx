import { useEffect, useState } from 'react';
import { AppPage, Button, DataTable, Select, Toolbar, useAppLocale, useDory, useMessages, type DataColumn } from '@getdory/app-ui';
import type { ScanResult } from '@getdory/app-sdk';

const messages = {
    en: {
        title: 'Local Notes',
        count: 'pinned notes',
        table: 'Table',
        notes: 'All notes',
        pinned: 'Pinned',
        explorer: 'Open Explorer',
        rows: 'Rows {first}–{last} of {total}',
        previous: 'Previous',
        next: 'Next',
        name: 'Title',
        owner: 'Owner',
        yes: 'Yes',
        no: 'No',
    },
    zh: {
        title: '本地笔记',
        count: '条置顶笔记',
        table: '数据表',
        notes: '全部笔记',
        pinned: '已置顶',
        explorer: '打开资源管理器',
        rows: '第 {first}–{last} 行，共 {total} 行',
        previous: '上一页',
        next: '下一页',
        name: '标题',
        owner: '所有者',
        yes: '是',
        no: '否',
    },
    ja: {
        title: 'ローカルノート',
        count: '件の固定済みノート',
        table: 'テーブル',
        notes: 'すべてのノート',
        pinned: '固定済み',
        explorer: 'エクスプローラーを開く',
        rows: '全 {total} 件中 {first}〜{last} 件',
        previous: '前へ',
        next: '次へ',
        name: 'タイトル',
        owner: '所有者',
        yes: 'はい',
        no: 'いいえ',
    },
    es: {
        title: 'Notas locales',
        count: 'notas fijadas',
        table: 'Tabla',
        notes: 'Todas las notas',
        pinned: 'Fijadas',
        explorer: 'Abrir el explorador',
        rows: 'Filas {first}–{last} de {total}',
        previous: 'Anterior',
        next: 'Siguiente',
        name: 'Título',
        owner: 'Propietario',
        yes: 'Sí',
        no: 'No',
    },
};

export default function App() {
    const dory = useDory();
    const text = useMessages(messages);
    const locale = useAppLocale();
    const columns: DataColumn[] = [
        { key: 'id', title: 'ID' },
        { key: 'title', title: text.name },
        { key: 'owner', title: text.owner },
        { key: 'pinned', title: text.pinned, render: (value) => (value ? text.yes : text.no) },
    ];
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
            .then((saved) => {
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
        void Promise.all([
            dory.data.scan({ table, offset, limit: 50 }, { signal }),
            dory.driver.invoke<number>('countPinned', {}, { signal }),
        ])
            .then(([records, count]) => {
                if (signal.aborted) return;
                setPage(records);
                setPinned(count);
                return dory.storage.set({ table }, { signal });
            })
            .catch((reason) => {
                if (!signal.aborted) setError(reason);
            });
        return () => controller.abort();
    }, [dory, table, offset]);
    return (
        <AppPage
            title={text.title}
            actions={
                <small>
                    {pinned?.toLocaleString(locale) ?? '—'} {text.count}
                </small>
            }
        >
            <Toolbar>
                <Select
                    aria-label={text.table}
                    disabled={!table}
                    value={table ?? 'notes'}
                    onChange={(event) => {
                        setOffset(0);
                        setTable(event.target.value);
                    }}
                >
                    <option value="notes">{text.notes}</option>
                    <option value="pinned">{text.pinned}</option>
                </Select>
                <Button
                    variant="outline"
                    disabled={!table}
                    onClick={() => void dory.workspace.openView({ view: 'dory.explorer', params: { table: table ?? 'notes' } })}
                >
                    {text.explorer}
                </Button>
            </Toolbar>
            <DataTable columns={columns} rows={page?.rows ?? []} loading={!page} error={error} />
            {page && page.rows.length > 0 && (
                <Toolbar>
                    <small>
                        {text.rows
                            .replace('{first}', (offset + 1).toLocaleString(locale))
                            .replace('{last}', page.nextOffset.toLocaleString(locale))
                            .replace('{total}', page.total?.toLocaleString(locale) ?? '—')}
                    </small>
                    <Button variant="outline" disabled={!offset} onClick={() => setOffset(offset - 50)}>
                        {text.previous}
                    </Button>
                    <Button disabled={!page.hasMore} onClick={() => setOffset(page.nextOffset)}>
                        {text.next}
                    </Button>
                </Toolbar>
            )}
        </AppPage>
    );
}
