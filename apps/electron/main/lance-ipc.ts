import type { ChildProcess } from 'node:child_process';

export type LanceAgentHandler = (userId: string, organizationId: string, input: unknown, signal: AbortSignal) => Promise<unknown>;

// Only the standalone Next child owns this channel. Never mount it as a renderer
// IPC handler or an HTTP server, nor allow the child to specify a method or path.
export function bindLanceAgent(child: ChildProcess, read: LanceAgentHandler) {
    const pending = new Map<string, AbortController>();
    child.on('message', message => {
        if (!message || typeof message !== 'object' || !('id' in message) || typeof message.id !== 'string' || !/^[a-f0-9-]{36}$/.test(message.id) || !('type' in message)) return;
        const { id } = message;
        if (message.type === 'dory:lance-cancel') return pending.get(id)?.abort();
        if (
            message.type !== 'dory:lance-read' ||
            pending.has(id) ||
            !('input' in message) ||
            !('organizationId' in message) ||
            typeof message.organizationId !== 'string' ||
            !('userId' in message) ||
            typeof message.userId !== 'string'
        )
            return;
        const reply = (result?: unknown) => {
            if (child.connected) child.send({ type: 'dory:lance-result', id, result }, () => {});
        };
        if (pending.size >= 4) return reply();
        const controller = new AbortController();
        pending.set(id, controller);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        void read(message.userId, message.organizationId, message.input, signal)
            .then(
                result => reply(signal.aborted ? undefined : result),
                () => reply(),
            )
            .finally(() => pending.delete(id));
    });
    child.once('disconnect', () => {
        for (const controller of pending.values()) controller.abort();
        pending.clear();
    });
}
