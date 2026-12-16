import { AppPage, useDoryContext, useMessages } from '@getdory/app-ui';

const messages = {
    en: { title: 'Hello Dory', connection: 'Connected to', hint: 'Development', edit: 'Edit frontend/src/App.tsx and save.' },
    zh: { title: '你好，Dory', connection: '已连接到', hint: '开发提示', edit: '编辑 frontend/src/App.tsx 并保存。' },
    ja: {
        title: 'こんにちは、Dory',
        connection: '接続先',
        hint: '開発のヒント',
        edit: 'frontend/src/App.tsx を編集して保存してください。',
    },
    es: { title: 'Hola, Dory', connection: 'Conexión a', hint: 'Desarrollo', edit: 'Edita frontend/src/App.tsx y guarda los cambios.' },
};

export default function App() {
    const { connectionName } = useDoryContext();
    const text = useMessages(messages);
    return (
        <AppPage title={text.title}>
            <p>
                {text.connection} <strong>{connectionName}</strong>
            </p>
            <details>
                <summary>{text.hint}</summary>
                <p>{text.edit}</p>
            </details>
        </AppPage>
    );
}
