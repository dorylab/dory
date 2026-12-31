import type { DBService } from '@dory/database';
import { randomUUID } from 'node:crypto';
import type { WorkWriteTurn } from '@/lib/actions/server/types';

type Turn = { organizationId: string; userId: string; workId: string; requestId: string };
// A Findings save can outlive the mode selected at the start of a turn.
export async function assertWorkFindingsWrite(db: DBService, owner: { organizationId: string; userId: string; sessionId: string }, requestId: string) {
    const session = await db.chat.writes.session(owner);
    if (!session || session.mode === 'read' || session.requestId !== requestId || session.approvalOnlyRequestId === requestId) throw new Error('Work write access changed.');
}

type Grant = Turn & { secret: string; access: WorkWriteTurn };
// Chat and MCP may be bundled separately by Next. Only the process serving the
// live turn owns this capability. Never persist it in chat metadata or prompts.
const host = globalThis as typeof globalThis & { doryWriteTurns?: Map<string, Grant> };
const active = (host.doryWriteTurns ??= new Map<string, Grant>());
export function bindWriteTurn(turn: Turn, access: WorkWriteTurn, signal: AbortSignal) {
    const secret = randomUUID();
    const release = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', release);
        if (active.get(turn.requestId)?.secret === secret) active.delete(turn.requestId);
    };
    const timer = setTimeout(release, 180000);
    timer.unref();
    if (!signal.aborted) {
        active.set(turn.requestId, { ...turn, access, secret });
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
    return grant && grant.secret === secret ? grant.access : undefined;
}
