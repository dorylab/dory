import { useQuery } from '@tanstack/react-query';
import { AppPage, ErrorState, Loading, useDory, useMessages } from '@getdory/app-ui';
import type { BackendMethods } from '@dory/generated';

const messages = {
    en: { title: 'Hello Dory', hint: 'Development', edit: 'Edit backend/src/index.ts and save.' },
    zh: { title: '你好，Dory', hint: '开发提示', edit: '编辑 backend/src/index.ts 并保存。' },
    ja: { title: 'こんにちは、Dory', hint: '開発のヒント', edit: 'backend/src/index.ts を編集して保存してください。' },
    es: { title: 'Hola, Dory', hint: 'Desarrollo', edit: 'Edita backend/src/index.ts y guarda los cambios.' },
};

export default function App() {
    const dory = useDory<BackendMethods>();
    const text = useMessages(messages);
    const { data: result, error } = useQuery({
        queryKey: ['welcome', text.title],
        queryFn: ({ signal }) => dory.backend.invoke('tables', {}, { signal }).then((tables) => tables.join(' · ') || '—'),
    });

    return (
        <AppPage title={text.title}>
            {error ? <ErrorState error={error} /> : result === undefined ? <Loading /> : <strong>{result}</strong>}
            <details>
                <summary>{text.hint}</summary>
                <p>{text.edit}</p>
            </details>
        </AppPage>
    );
}
