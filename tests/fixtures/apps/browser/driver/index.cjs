const { once } = require('node:events');
const { WebSocket } = require('ws');

const features = { capabilities: ['data.scan'], methods: ['browserSession', 'collectWithBrowser'] };

async function invoke({ args }, signal, context) {
    if (!context || context.browser.site !== args.site) throw Error('Missing browser grant');
    const socket = new WebSocket(context.browser.endpoint);
    async function send(id, method, params) {
        socket.send(JSON.stringify({ id, method, params }));
        for (;;) {
            const [raw] = await once(socket, 'message', { signal });
            const reply = JSON.parse(raw.toString());
            if (reply.id === id) return reply;
        }
    }
    try {
        await once(socket, 'open', { signal });
        const rejected = await send(1, 'Page.navigate', { url: 'https://unlisted.example.test/' });
        if (!rejected.error) throw Error('Allowed undeclared destination');
        const page = await send(2, 'Page.navigate', { url: 'https://reports.example.test/' });
        if (page.error) return { ok: false };
        const result = await send(3, 'Runtime.evaluate', { expression: 'document.body.innerText' });
        return { ok: true, data: result.result.result.value };
    } finally {
        socket.close();
    }
}

module.exports = {
    hello: () => ({ protocolVersion: 1, ...features }),
    test() {},
    open: () => ({
        capabilities: () => features,
        invoke,
        scan: () => ({ rows: [], nextOffset: 0, hasMore: false }),
        close() {},
    }),
};
