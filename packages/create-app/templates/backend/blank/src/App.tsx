import { useEffect, useState } from 'react';
import { AppPage, ErrorState, Loading, useDory, useMessages } from '@getdory/app-ui';
import type { contract } from '../shared/contract';

const messages = {
    en: { title: 'Hello Dory', edit: 'Edit backend/index.ts and save.' },
    zh: { title: '你好，Dory', edit: '编辑 backend/index.ts 并保存。' },
    ja: { title: 'こんにちは、Dory', edit: 'backend/index.ts を編集して保存してください。' },
    es: { title: 'Hola, Dory', edit: 'Edita backend/index.ts y guarda los cambios.' },
};

export default function App() {
    const dory = useDory<typeof contract>();
    const text = useMessages(messages);
    const [result, setResult] = useState<string>();
    const [error, setError] = useState<Error>();
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setError(undefined);
        void dory.backend
            .invoke('greet', { greeting: text.title }, { signal })
            .then(value => {
                if (!signal.aborted) setResult(value);
            })
            .catch(reason => {
                if (!signal.aborted) setError(reason);
            });
        return () => controller.abort();
    }, [dory, text.title]);

    return (
        <AppPage title={text.title}>
            {error ? <ErrorState error={error} /> : result === undefined ? <Loading /> : <strong>{result}</strong>}
            <p>{text.edit}</p>
        </AppPage>
    );
}
