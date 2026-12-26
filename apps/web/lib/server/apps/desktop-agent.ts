import { randomUUID } from 'node:crypto';
import { ActionError } from '@dory/actions';
import type { LanceInput, LanceRead } from '@dory/app-host/lance-agent';
import type { PluginRequest } from '@dory/app-host/work-agent';
import { isDesktopAgentRuntime } from '@dory/shared/runtime';

const forbidden = () => new ActionError('ACTION_FORBIDDEN', 'Desktop plugin unavailable.');
type Owner = { userId: string; organizationId: string };

// Only the forked Desktop server uses this channel. A standalone Next dev
// worker also has a parent IPC channel, but it leads to the Next supervisor.
export function desktopAgent(owner: Owner, channel: 'lance', input: LanceInput, signal: AbortSignal): Promise<LanceRead>;
export function desktopAgent(owner: Owner, channel: 'plugin', input: PluginRequest, signal: AbortSignal): Promise<unknown>;
export async function desktopAgent(owner: Owner, channel: 'lance' | 'plugin', input: PluginRequest | LanceInput, signal: AbortSignal) {
    if (!process.connected || !process.send || !isDesktopAgentRuntime()) throw forbidden();
    const id = randomUUID();
    const { userId, organizationId } = owner;
    return new Promise<unknown>((resolve, reject) => {
        function clear() {
            process.off('message', message);
            process.off('disconnect', abort);
            signal.removeEventListener('abort', abort);
        }
        function abort() {
            clear();
            if (process.connected) process.send?.({ type: `dory:${channel}-cancel`, id }, () => {});
            reject(forbidden());
        }
        function message(data: unknown) {
            const reply = data as { type: string; id: string; result?: unknown };
            if (reply?.type !== `dory:${channel}-result` || reply.id !== id) return;
            clear();
            if (reply.result === undefined) reject(forbidden());
            else resolve(reply.result);
        }
        signal.throwIfAborted();
        process.on('message', message);
        process.once('disconnect', abort);
        signal.addEventListener('abort', abort, { once: true });
        process.send?.({ type: channel === 'lance' ? 'dory:lance-read' : 'dory:plugin-request', id, userId, organizationId, input }, error => {
            if (error) abort();
        });
    });
}
