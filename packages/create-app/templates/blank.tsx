import { AppPage, useDoryContext } from '@getdory/app-ui';

export default function App() {
    const { connectionName } = useDoryContext();
    return (
        <AppPage title="Hello Dory">
            <p>
                Connected to {connectionName}. Edit <code>src/App.tsx</code> and save.
            </p>
        </AppPage>
    );
}
