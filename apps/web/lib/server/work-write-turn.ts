import { randomUUID } from 'node:crypto';

type Turn = { organizationId: string; userId: string; workId: string; requestId: string };
type WriteTool = { importOnly?: boolean; description: string; execute: (input: unknown) => Promise<unknown> };
type Grant = Turn & { secret: string; tool: WriteTool };
// Chat and MCP may be bundled separately by Next. Only the process serving the
// live turn owns this capability. Never persist it in chat metadata or prompts.
const host = globalThis as typeof globalThis & { doryWriteTurns?: Map<string, Grant> };
const active = (host.doryWriteTurns ??= new Map<string, Grant>());
export function bindWriteTurn(turn: Turn, tool: WriteTool, signal: AbortSignal) {
    const secret = randomUUID();
    const release = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', release);
        if (active.get(turn.requestId)?.secret === secret) active.delete(turn.requestId);
    };
    const timer = setTimeout(release, 180000);
    timer.unref();
    if (!signal.aborted) {
        active.set(turn.requestId, { ...turn, tool, secret });
        signal.addEventListener('abort', release, { once: true });
    }
    return { release, secret };
}
function find(turn: Turn) {
    const grant = active.get(turn.requestId);
    if (grant && grant.workId === turn.workId && grant.userId === turn.userId && grant.organizationId === turn.organizationId) return grant;
}
export function bridgeWriteTurn(
    owner: Pick<Turn, 'userId' | 'organizationId'>,
    turn: Pick<Turn, 'workId' | 'requestId'> | null,
): (Pick<Turn, 'workId' | 'requestId'> & { writeGrant?: string }) | null {
    if (!turn) return null;
    const writeGrant = find({ ...owner, ...turn })?.secret;
    return writeGrant ? { ...turn, writeGrant } : turn;
}
export function resolveWriteTurn(turn: Turn, secret: string | null) {
    const grant = find(turn);
    return grant && grant.secret === secret ? grant.tool : undefined;
}
