import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState, Toolbar, useAppLocale, useDory, useDoryContext, useMessages } from '@getdory/app-ui';
import type { AppQuery } from '@getdory/app-sdk';
import type { BackendMethods } from '@dory/generated';
import Explorer from './Explorer';

import styles from './Activity.module.css';

const messages = {
    en: {
        summary: 'Stream summary',
        cancel: 'Cancel',
        events: 'events',
        unavailable: 'Configure the model service in Dory for summaries.',
    },
    zh: { summary: '流式摘要', cancel: '取消', events: '条事件', unavailable: '请在 Dory 中配置模型服务以生成摘要。' },
    ja: {
        summary: '要約を生成',
        cancel: 'キャンセル',
        events: '件のイベント',
        unavailable: '要約を生成するには Dory でモデルを設定してください。',
    },
    es: {
        summary: 'Generar resumen',
        cancel: 'Cancelar',
        events: 'eventos',
        unavailable: 'Configura el servicio del modelo en Dory para generar resúmenes.',
    },
};

function Insights({ query }: { query: AppQuery }) {
    const dory = useDory<BackendMethods>();
    const context = useDoryContext();
    const text = useMessages(messages);
    const locale = useAppLocale();
    const [bins, setBins] = useState<number[]>([]);
    const [answer, setAnswer] = useState('');
    const [error, setError] = useState<Error>();
    const [progress, setProgress] = useState<number>();
    const stream = useRef<AbortController | undefined>(undefined);
    const { viewId, from, to, keyword } = query;
    const level = query.filters?.[0]?.value?.toString();

    useEffect(() => {
        setAnswer('');
        setProgress(undefined);
        setBins([]);
        setError(undefined);
        const controller = new AbortController();
        const { signal } = controller;
        void dory.backend
            .invoke('countEvents', { viewId, from, to, keyword, level }, { signal })
            .then((value) => {
                if (!signal.aborted) setBins(value);
            })
            .catch((reason) => {
                if (!signal.aborted) setError(reason);
            });
        return () => {
            controller.abort();
            stream.current?.abort();
        };
    }, [dory, viewId, from, to, keyword, level]);

    async function summarize() {
        const controller = new AbortController();
        stream.current = controller;
        setProgress(0);
        setAnswer('');
        setError(undefined);
        try {
            const events = dory.backend.stream('summarizeEvents', { viewId, from, to, keyword, level }, { signal: controller.signal });
            for await (const event of events) {
                if (event.type === 'progress') setProgress(event.value);
                if (event.type === 'chunk') setAnswer((previous) => previous + event.value);
            }
        } catch (reason) {
            if (!controller.signal.aborted) setError(reason instanceof Error ? reason : new Error('BACKEND_EXECUTION'));
        } finally {
            if (stream.current === controller) setProgress(undefined);
        }
    }

    return (
        <>
            <section className={styles.activity} aria-label={text.events}>
                <div>
                    <strong>{bins.length ? bins.reduce((sum, n) => sum + n, 0).toLocaleString(locale) : '—'}</strong> {text.events}
                </div>
                <div className={styles.chart}>
                    {bins.map((n, i) => (
                        <span key={i} title={n.toLocaleString(locale)} style={{ height: (n * 100) / Math.max(1, ...bins) + '%' }} />
                    ))}
                </div>
            </section>
            <Toolbar>
                {!context.backend?.methods.includes('summarizeEvents') ? (
                    <small>{text.unavailable}</small>
                ) : progress === undefined ? (
                    <Button variant="outline" onClick={() => void summarize()}>
                        {text.summary}
                    </Button>
                ) : (
                    <Button onClick={() => stream.current?.abort()}>
                        {text.cancel} · {Math.round(progress * 100)}%
                    </Button>
                )}
                <span aria-live="polite">{answer}</span>
            </Toolbar>
            {error && <ErrorState error={error} />}
        </>
    );
}

export default function App() {
    return <Explorer Activity={Insights} />;
}
