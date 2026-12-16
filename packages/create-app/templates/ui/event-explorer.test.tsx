import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { DoryProvider } from '@getdory/app-ui';
import App from '../../frontend/src/App';

const { save } = vi.hoisted(() => ({ save: vi.fn(async () => {}) }));
vi.mock('@getdory/app-sdk', () => ({
    createDoryApp: async () => ({
        app: {
            ready: async () => {},
            getContext: async () => ({ locale: 'en', connectionName: 'Sample' }),
            onThemeChange() {},
            dispose() {},
        },
        storage: { get: async () => ({}), set: save },
        views: { list: async () => [] },
    }),
}));

test('Enter saves the search keyword', async () => {
    const user = userEvent.setup();
    render(
        <DoryProvider>
            <App />
        </DoryProvider>,
    );
    await user.type(await screen.findByRole('searchbox'), 'timeout{Enter}');
    await waitFor(() => expect(save).toHaveBeenCalledWith({ keyword: 'timeout' }));
});
