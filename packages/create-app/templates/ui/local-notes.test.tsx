import { render, screen, waitFor } from '@testing-library/react';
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
        storage: { get: async () => ({}), set: async () => {} },
        driver: { invoke: async () => 0 },
        data: { scan: async () => ({ rows: [] }) },
        backend: { invoke: async () => ({ notes: [], total: 0, pinned: 0, favorites: [] }) },
    }),
}));

test('the table can be filtered by pinned notes', async () => {
    const user = userEvent.setup();
    render(
        <DoryProvider>
            <App />
        </DoryProvider>,
    );
    const select = await screen.findByRole<HTMLButtonElement>('combobox');
    await waitFor(() => expect(select.disabled).toBe(false));
    select.focus();
    await user.keyboard('p');
    await waitFor(() => expect(select.textContent).toMatch(/^Pinned/));
});
