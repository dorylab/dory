import { ipcRenderer } from 'electron';

const actions = ['back', 'forward', 'reload', 'external'] as const;
type Labels = Record<(typeof actions)[number] | 'locale' | 'failed', string>;
type State = { origin: string; back: boolean; forward: boolean; failed: boolean };

ipcRenderer.once('chat-link:labels', (_event, labels: Labels) => {
    document.documentElement.lang = labels.locale;
    document.querySelector('#external span')!.textContent = labels.external;
    document.querySelector('#failed')!.textContent = labels.failed;
    for (const action of actions) {
        const button = document.querySelector<HTMLButtonElement>('#' + action)!;
        button.title = labels[action];
        button.setAttribute('aria-label', labels[action]);
        button.addEventListener('click', () => ipcRenderer.send('chat-link:action', action));
    }
});

ipcRenderer.on('chat-link:state', (_event, state: State) => {
    const address = document.querySelector<HTMLElement>('#origin')!;
    address.textContent = address.title = state.origin;
    document.querySelector<HTMLButtonElement>('#back')!.disabled = !state.back;
    document.querySelector<HTMLButtonElement>('#forward')!.disabled = !state.forward;
    document.querySelector<HTMLElement>('#failed')!.hidden = !state.failed;
});
