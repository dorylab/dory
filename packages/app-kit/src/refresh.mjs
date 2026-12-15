// Injected at development time only, before React DOM registers its renderer.
import Refresh from 'react-refresh/runtime';

Refresh.injectIntoGlobalHook(window);
window.__doryRefresh = Refresh;

const notify = error => {
    const message = error ? String(error.message ?? 'Runtime error').slice(0, 1024) : '';
    window.parent.postMessage({ type: 'dory:dev-error', message }, '*');
};
window.addEventListener('error', event => notify(event.error ?? event));
window.addEventListener('unhandledrejection', event => notify(event.reason ?? event));

// Serialize updates so registration and render always refer to the same module graph.
let sequence = Promise.resolve();
let revision = 0;
window.addEventListener('message', ({ source, origin, data }) => {
    if (source !== parent || !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin) || data?.type !== 'dory:refresh') return;
    if (!Number.isSafeInteger(data.revision) || data.revision <= revision) return;
    revision = data.revision;
    sequence = sequence
        .then(async () => {
            if (data.css) {
                await Promise.all(
                    Array.from(
                        document.querySelectorAll('link[rel=stylesheet]'),
                        link =>
                            new Promise((resolve, reject) => {
                                const next = link.cloneNode();
                                next.href = new URL(link.href).pathname + '?revision=' + data.revision;
                                next.onload = () => {
                                    link.remove();
                                    resolve();
                                };
                                next.onerror = () => {
                                    next.remove();
                                    reject(Error('Failed to reload styles.'));
                                };
                                link.after(next);
                            }),
                    ),
                );
            }
            if (data.js) {
                await import(new URL('/assets/app.js?revision=' + data.revision, location.href).href);
                Refresh.performReactRefresh();
            }
            notify();
        })
        .catch(notify);
});
