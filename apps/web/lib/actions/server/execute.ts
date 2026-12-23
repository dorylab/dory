import { ActionError, executeAction as executeRegisteredAction } from '@dory/actions';
import type { ActionContext, ActionExecutionEnvelope, ActionId, ExecuteActionOptions } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { DrizzleQueryError } from 'drizzle-orm';
import { webActionRegistry } from './registry';
import type { WebActionServices } from './types';

export async function executeAction<TOutput = unknown>(
    ctx: ActionContext<WebActionServices>,
    actionId: ActionId,
    input: unknown,
    options?: ExecuteActionOptions,
): Promise<ActionExecutionEnvelope<TOutput>> {
    try {
        return await executeRegisteredAction<TOutput, WebActionServices>(webActionRegistry, ctx, actionId, input, options);
    } catch (error) {
        // Keep actionable domain failures distinguishable from storage failures.
        if (
            (actionId.startsWith('knowledge.') ||
                actionId.startsWith('work.project.') ||
                ['work.runHandoffSql', 'work.prepareSqlHandoff', 'work.getSqlHandoff'].includes(actionId)) &&
            error instanceof ActionError &&
            error.cause instanceof DatabaseError &&
            [400, 403, 404, 409, 410].includes(error.cause.code)
        ) {
            const { code: status, message } = error.cause;
            throw new ActionError(status === 403 ? 'ACTION_RESOURCE_FORBIDDEN' : 'ACTION_INPUT_INVALID', message, { status, cause: error });
        }
        // Query errors include bound parameters, which can contain entire reports.
        if (error instanceof ActionError && error.cause instanceof DrizzleQueryError) {
            throw new ActionError('ACTION_EXECUTION_FAILED', 'Unable to access application storage. Please try again.', { cause: error });
        }
        throw error;
    }
}
