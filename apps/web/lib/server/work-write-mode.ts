import type { WorkWriteMode } from '@dory/shared/types/work-write';

// The stored mode belongs to the conversation. Only the bound request can
// narrow automatic execution to a human review, never upgrade read-only access.
export function workTurnMode(state: { mode: WorkWriteMode; approvalOnlyRequestId?: string | null }, requestId: string): WorkWriteMode {
    return state.mode === 'full' && state.approvalOnlyRequestId === requestId ? 'ask' : state.mode;
}
