import { useEffect, useState } from 'react';
import { AppPage, Button, DataTable, ErrorState, Input, Select, Toolbar, useAppLocale, useDory, useMessages } from '@getdory/app-ui';
import type { BackendMethods } from '@dory/generated';

const messages = {
    en: {
        title: 'Local Notes',
        all: 'All notes',
        pinned: 'Pinned',
        favorites: 'Favorites',
        search: 'Search notes',
        name: 'Title',
        owner: 'Owner',
        add: 'Add to favorites',
        remove: 'Remove from favorites',
    },
    zh: {
        title: '本地笔记',
        all: '全部笔记',
        pinned: '已置顶',
        favorites: '收藏',
        search: '搜索笔记',
        name: '标题',
        owner: '所有者',
        add: '添加收藏',
        remove: '取消收藏',
    },
    ja: {
        title: 'ローカルノート',
        all: 'すべてのノート',
        pinned: '固定済み',
        favorites: 'お気に入り',
        search: 'ノートを検索',
        name: 'タイトル',
        owner: '所有者',
        add: 'お気に入りに追加',
        remove: 'お気に入りから削除',
    },
    es: {
        title: 'Notas locales',
        all: 'Todas las notas',
        pinned: 'Fijadas',
        favorites: 'Favoritas',
        search: 'Buscar notas',
        name: 'Título',
        owner: 'Autor',
        add: 'Añadir a favoritas',
        remove: 'Quitar de favoritas',
    },
};

type Search = BackendMethods['searchNotes'];
export default function App() {
    const dory = useDory<BackendMethods>();
    const text = useMessages(messages);
    const locale = useAppLocale();
    const [keyword, setKeyword] = useState('');
    const [category, setCategory] = useState<Search['input']['category']>('all');
    const [page, setPage] = useState<Search['output']>();
    const [error, setError] = useState<Error>();
    const [busy, setBusy] = useState(false);
    const [revision, reload] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setError(undefined);
        const timer = setTimeout(() => {
            void dory.backend
                .invoke('searchNotes', { keyword, category }, { signal })
                .then((result) => {
                    if (!signal.aborted) setPage(result);
                })
                .catch((reason) => {
                    if (!signal.aborted) setError(reason);
                });
        }, 120);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [dory, keyword, category, revision]);
    async function favorite(id: number, enabled: boolean) {
        setBusy(true);
        try {
            await dory.backend.invoke('favorite', { id, enabled });
            reload((n) => n + 1);
        } catch (reason) {
            setError(reason instanceof Error ? reason : new Error('BACKEND_EXECUTION'));
        } finally {
            setBusy(false);
        }
    }

    return (
        <AppPage title={text.title}>
            <Toolbar>
                <Input
                    type="search"
                    placeholder={text.search}
                    aria-label={text.search}
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                />
                <Select
                    aria-label={text.all}
                    value={category}
                    onChange={(event) =>
                        setCategory(event.target.value === 'pinned' ? 'pinned' : event.target.value === 'favorites' ? 'favorites' : 'all')
                    }
                >
                    {(['all', 'pinned', 'favorites'] as const).map((key) => {
                        const count = key === 'all' ? page?.total : key === 'pinned' ? page?.pinned : page?.favorites.length;
                        return (
                            <option key={key} value={key}>
                                {text[key]} · {count?.toLocaleString(locale) ?? '—'}
                            </option>
                        );
                    })}
                </Select>
            </Toolbar>
            {error ? (
                <ErrorState error={error} retry={() => reload((n) => n + 1)} />
            ) : (
                <DataTable
                    rows={page?.notes ?? []}
                    loading={!page}
                    columns={[
                        { key: 'title', title: text.name },
                        { key: 'owner', title: text.owner },
                        {
                            key: 'id',
                            title: text.favorites,
                            render: (value) => {
                                const id = Number(value);
                                const active = page?.favorites.includes(id);
                                return (
                                    <Button
                                        variant="outline"
                                        disabled={busy}
                                        aria-pressed={active}
                                        aria-label={active ? text.remove : text.add}
                                        onClick={() => void favorite(id, !active)}
                                    >
                                        {active ? '★' : '☆'}
                                    </Button>
                                );
                            },
                        },
                    ]}
                />
            )}
        </AppPage>
    );
}
