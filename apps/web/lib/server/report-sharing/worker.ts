import 'server-only';

import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';
import { openShareCredential, shareRequest, type Devices } from './device';
import { readSmallJson } from './protocol';

const confirmation = z.object({ operationId: z.string(), status: z.literal('revoked') });

export async function retryShareRevocations(devices: Devices) {
    for (let count = 0; count < 10; count++) {
        const task = await devices.claimRevocation(new Date());
        if (!task) return;
        const { operationId, leaseId, organizationId, userId } = task;
        let error: 'RECONNECT' | 'UNCONFIRMED' | 'UNAVAILABLE' | undefined;
        try {
            const binding = await devices.binding({ organizationId, userId, id: task.bindingId });
            if (!binding || binding.id !== task.bindingId) throw new DatabaseError('RECONNECT', 401);
            const { token } = await openShareCredential(binding);
            const response = await shareRequest(binding.origin, '/api/report-sharing/operations/' + encodeURIComponent(operationId), { method: 'DELETE' }, token);
            const receipt = response.ok ? confirmation.safeParse(await readSmallJson(response).catch(() => null)) : null;
            if (response.status === 401 || response.status === 403) error = 'RECONNECT';
            else if (!receipt?.success || receipt.data.operationId !== operationId) error = 'UNCONFIRMED';
        } catch (cause) {
            error = cause instanceof DatabaseError && cause.code === 401 ? 'RECONNECT' : 'UNAVAILABLE';
        }
        if (!error) {
            await devices.finishRevocation({ operationId, leaseId });
        } else {
            const delay = error === 'RECONNECT' ? 3600_000 : Math.min(3600_000, 15_000 * 2 ** Math.min(task.attempts, 8));
            await devices.finishRevocation({ operationId, leaseId, error, retryAt: new Date(Date.now() + delay) });
        }
    }
}
