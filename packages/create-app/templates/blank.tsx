import { AppPage, useDoryContext, useMessages } from '@getdory/app-ui';

const messages = {
    en: { title: 'Hello Dory', connection: 'Connected to', edit: 'Edit src/App.tsx and save.' },
    zh: { title: '你好，Dory', connection: '已连接到', edit: '编辑 src/App.tsx 并保存。' },
    ja: { title: 'こんにちは、Dory', connection: '接続先', edit: 'src/App.tsx を編集して保存してください。' },
    es: { title: 'Hola, Dory', connection: 'Conexión a', edit: 'Edita src/App.tsx y guarda los cambios.' },
};

export default function App() {
    const { connectionName } = useDoryContext();
    const text = useMessages(messages);
    return (
        <AppPage title={text.title}>
            <p>
                {text.connection} <strong>{connectionName}</strong>
            </p>
            <p>{text.edit}</p>
        </AppPage>
    );
}
