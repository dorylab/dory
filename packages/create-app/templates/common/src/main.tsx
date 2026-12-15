import { createRoot } from 'react-dom/client';
import { DoryProvider } from '@getdory/app-ui';
import App from './App';
import '@getdory/app-ui/styles.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(
    <DoryProvider>
        <App />
    </DoryProvider>,
);
