import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { DoryProvider } from '@getdory/app-ui';
import App from '../../frontend/src/App';

vi.mock('@getdory/app-sdk', () => ({
    createDoryApp: async () => ({
        app: {
            ready: async () => {},
            getContext: async () => ({ locale: 'en', connectionName: 'Sample' }),
            onThemeChange() {},
            dispose() {},
        },
        backend: { invoke: async (method: string) => (method === 'tables' ? ['notes'] : 'Sample') },
    }),
}));

test('the development hint expands on demand', async () => {
    const user = userEvent.setup();
    render(
        <DoryProvider>
            <App />
        </DoryProvider>,
    );
    const hint = await screen.findByText('Development');
    expect(hint.closest('details')?.open).toBe(false);
    await user.click(hint);
    expect(hint.closest('details')?.open).toBe(true);
});
