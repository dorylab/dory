import { ActionError } from '@dory/actions';

export function localRuntimeErrorResponse(error: unknown): Response {
    if (error instanceof ActionError) return Response.json({ ok: false, code: error.code, error: error.message }, { status: error.status });
    if (error instanceof Error && 'status' in error && error.status === 403) return Response.json({ ok: false, code: 'FORBIDDEN', error: error.message }, { status: 403 });
    throw error;
}
