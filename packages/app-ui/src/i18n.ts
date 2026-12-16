import { createContext, useContext } from 'react';

export type AppLocale = 'en' | 'zh' | 'ja' | 'es';

export function appLocale(value?: string): AppLocale {
    const language = value?.split(/[-_]/, 1)[0].toLowerCase();
    return language === 'zh' || language === 'ja' || language === 'es' ? language : 'en';
}

// Standalone components and the initial handshake have no host context yet.
export const LocaleContext = createContext(appLocale(typeof window === 'undefined' ? undefined : window.navigator.language));

export function useAppLocale(): AppLocale {
    return useContext(LocaleContext);
}

/** All four languages must contain the same keys, including translated accessible labels. */
export function useMessages<Key extends string>(messages: Record<AppLocale, Record<Key, string>>): Record<Key, string> {
    return messages[useAppLocale()];
}

const messages = {
    en: {
        loading: 'Loading…',
        connecting: 'Connecting to Dory…',
        empty: 'No rows to show.',
        retry: 'Try again',
        failed: 'Something went wrong.',
        select: 'Select a view before querying.',
        bytes: 'bytes',
    },
    zh: {
        loading: '加载中…',
        connecting: '正在连接 Dory…',
        empty: '暂无数据。',
        retry: '重试',
        failed: '操作失败。',
        select: '请先选择视图再查询。',
        bytes: '字节',
    },
    ja: {
        loading: '読み込み中…',
        connecting: 'Dory に接続しています…',
        empty: '表示するデータがありません。',
        retry: '再試行',
        failed: 'エラーが発生しました。',
        select: 'クエリを実行する前にビューを選択してください。',
        bytes: 'バイト',
    },
    es: {
        loading: 'Cargando…',
        connecting: 'Conectando con Dory…',
        empty: 'No hay filas para mostrar.',
        retry: 'Reintentar',
        failed: 'Se ha producido un error.',
        select: 'Selecciona una vista antes de consultar los datos.',
        bytes: 'bytes',
    },
};

export function useUiMessages() {
    return useMessages(messages);
}
