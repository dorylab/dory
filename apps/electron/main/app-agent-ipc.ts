import type { ChildProcess } from 'node:child_process';

type Handler = (userId: string, organizationId: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
export type AppAgents = { readLanceAgent: Handler; runPluginAgent: Handler };

// Only the standalone Next child owns this channel. Never mount it as a renderer
// IPC handler or an HTTP server. The handlers validate requests in Main.
export function bindAppAgents(child: ChildProcess, agents: AppAgents) {
    const pending = new Map<string, AbortController>();
    child.on('message', message => {
        if (!message || typeof message !== 'object' || !('id' in message) || typeof message.id !== 'string' || !/^[a-f0-9-]{36}$/.test(message.id) || !('type' in message)) return;
        const { id, type } = message;
        const plugin = type === 'dory:plugin-request' || type === 'dory:plugin-cancel';
        const key = (plugin ? 'plugin:' : 'lance:') + id;
        if (type === 'dory:lance-cancel' || type === 'dory:plugin-cancel') return pending.get(key)?.abort();
        if (
            (type !== 'dory:lance-read' && type !== 'dory:plugin-request') ||
            pending.has(key) ||
            !('input' in message) ||
            !('organizationId' in message) ||
            typeof message.organizationId !== 'string' ||
            !('userId' in message) ||
            typeof message.userId !== 'string'
        )
            return;
        const reply = (result?: unknown) => {
            if (child.connected) child.send({ type: plugin ? 'dory:plugin-result' : 'dory:lance-result', id, result }, () => {});
        };
        if (pending.size >= 4) return reply();
        const controller = new AbortController();
        pending.set(key, controller);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        const handle = plugin ? agents.runPluginAgent : agents.readLanceAgent;
        void handle(message.userId, message.organizationId, message.input, signal)
            .then(
                result => reply(signal.aborted ? undefined : result),
                () => reply(),
            )
            .finally(() => pending.delete(key));
    });
    child.once('disconnect', () => {
        for (const controller of pending.values()) controller.abort();
        pending.clear();
    });
}
