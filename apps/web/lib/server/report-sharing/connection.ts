import 'server-only';

import { randomBytes } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { z } from 'zod';

import { refreshMaintenance } from '../maintenance';
import { cloudShareOrigin, openShareCredential, sealShareCredential, shareOrigin, shareRequest, tokenPattern, type Binding, type Devices, type Scope } from './device';
import { approvalCode, authorizationLifetime, challengeFor, readSmallJson, requestLifetime } from './protocol';

const bindingId = z.string().min(1).max(256);
export const connectionAction = z.discriminatedUnion('action', [
    z.object({ action: z.literal('start'), origin: z.string().trim().min(1).max(512).optional(), bindingId: bindingId.optional() }).strict(),
    z.object({ action: z.literal('poll'), id: z.string().uuid() }).strict(),
    z.object({ action: z.literal('cancel'), id: z.string().uuid() }).strict(),
    z.object({ action: z.literal('activate'), bindingId }).strict(),
    z.object({ action: z.literal('disconnect'), bindingId }).strict(),
    z.object({ action: z.literal('wake') }).strict(),
]);

const authorized = z.discriminatedUnion('status', [
    z.object({ status: z.literal('pending') }),
    z.object({ status: z.literal('denied') }),
    z.object({
        status: z.literal('connected'),
        id: z.string().uuid(),
        token: z.string().regex(tokenPattern),
        expiresAt: z.number().int().positive(),
        remoteUserId: bindingId,
        remoteOrganizationId: bindingId,
        label: z.string().max(1024),
    }),
]);

type Attempt = {
    id?: string;
    origin: string;
    session: string;
    verifier: string;
    expiresAt: number;
    expected?: Pick<Binding, 'remoteUserId' | 'remoteOrganizationId'>;
};

// Desktop runs one local Node service. A restart or a new attempt invalidates the verifier.
const state = globalThis as typeof globalThis & { reportShareAttempts?: Map<string, Attempt> };
const attempts = (state.reportShareAttempts ??= new Map<string, Attempt>());

function assertCurrent(key: string, attempt: Attempt) {
    if (attempts.get(key) !== attempt || attempt.expiresAt <= Date.now()) throw new DatabaseError('EXPIRED', 409);
}

async function post(origin: string, input: object, token?: string) {
    const response = await shareRequest(origin, '/api/report-sharing/auth', { method: 'POST', body: JSON.stringify(input) }, token);
    if (!response.ok) throw new DatabaseError(response.status === 410 ? 'EXPIRED' : response.status === 403 ? 'DENIED' : 'UNAVAILABLE', response.status);
    return readSmallJson(response);
}

async function start(key: string, session: string, origin: string, expected?: Binding) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = challengeFor(verifier);
    const attempt: Attempt = {
        origin,
        session,
        verifier,
        expiresAt: Date.now() + requestLifetime,
        expected: expected && { remoteOrganizationId: expected.remoteOrganizationId, remoteUserId: expected.remoteUserId },
    };
    attempts.set(key, attempt);
    const probe = await shareRequest(origin, '/api/report-sharing/capabilities');
    const result =
        probe.ok &&
        z
            .object({ version: z.literal(1), audiences: z.array(z.string()), maxItems: z.number().positive(), maxHtmlBytes: z.number().positive() })
            .safeParse(await readSmallJson(probe));
    if (!result || !result.success || !['member', 'link'].every(kind => result.data.audiences.includes(kind))) throw new DatabaseError('INCOMPATIBLE', 409);
    assertCurrent(key, attempt);
    const { id } = z.object({ id: z.string().uuid() }).parse(await post(origin, { action: 'start', challenge }));
    assertCurrent(key, attempt);
    attempt.id = id;
    return { id, url: origin + '/report-sharing/authorize?requestId=' + id, code: approvalCode(challenge) };
}

async function poll(devices: Devices, scope: Scope, key: string, attempt: Attempt) {
    assertCurrent(key, attempt);
    const { origin, id, verifier, expected } = attempt;
    const result = authorized.parse(await post(origin, { action: 'exchange', id, verifier }));
    if (result.status === 'pending') return { status: 'pending' };
    if (result.status === 'denied') {
        if (attempts.get(key) === attempt) attempts.delete(key);
        throw new DatabaseError('DENIED', 403);
    }
    const { remoteUserId, remoteOrganizationId, label, token, expiresAt } = result;
    try {
        if (result.id !== id || expiresAt <= Date.now() || expiresAt > Date.now() + authorizationLifetime + 300_000) throw new DatabaseError('EXPIRED', 409);
        if (expected && (expected.remoteUserId !== remoteUserId || expected.remoteOrganizationId !== remoteOrganizationId)) throw new DatabaseError('WRONG_ACCOUNT', 403);
        const identity = { userId: scope.userId, organizationId: scope.organizationId, origin, remoteUserId, remoteOrganizationId };
        const credentialEncrypted = await sealShareCredential(identity, token, expiresAt);
        const prior = (await devices.bindings(scope)).find(
            binding => binding.origin === origin && binding.remoteUserId === remoteUserId && binding.remoteOrganizationId === remoteOrganizationId,
        );
        const previous = prior && (await openShareCredential(prior).catch(() => null));
        assertCurrent(key, attempt);
        attempts.delete(key);
        await devices.bind({ ...identity, credentialEncrypted, label });
        // Never revoke a credential belonging to another service, account or workspace.
        if (previous && previous.token !== token) await post(origin, { action: 'disconnect' }, previous.token).catch(() => null);
    } catch (error) {
        // A cancelled or superseded exchange can still have minted a remote credential.
        await post(origin, { action: 'disconnect' }, token).catch(() => null);
        throw error;
    }
    refreshMaintenance('shareRevocations');
    return { status: 'connected' };
}

async function getBinding(devices: Devices, scope: Scope, id: string) {
    const binding = await devices.binding({ ...scope, id });
    if (!binding || binding.id !== id) throw new DatabaseError('RECONNECT', 401);
    return binding;
}

export async function updateConnection(devices: Devices, scope: Scope, session: string, input: z.infer<typeof connectionAction>) {
    if (getRuntimeForServer() !== 'desktop') throw new DatabaseError('UNAVAILABLE', 404);
    for (const [key, value] of attempts) if (value.expiresAt <= Date.now()) attempts.delete(key);
    const key = JSON.stringify([scope.userId, scope.organizationId]);
    if (input.action === 'poll' || input.action === 'cancel') {
        const attempt = attempts.get(key);
        if (!attempt || attempt.id !== input.id || attempt.session !== session) throw new DatabaseError('EXPIRED', 409);
        if (input.action === 'poll') return poll(devices, scope, key, attempt);
        attempts.delete(key);
        return { status: 'cancelled' };
    }
    if (input.action === 'wake') {
        await devices.wakeRevocations(scope);
    } else {
        attempts.delete(key);
        if (input.action === 'start') {
            const binding = input.bindingId ? await getBinding(devices, scope, input.bindingId) : undefined;
            const origin = binding?.origin ?? (input.origin ? shareOrigin(input.origin) : cloudShareOrigin());
            return start(key, session, origin, binding);
        }
        const binding = await getBinding(devices, scope, input.bindingId);
        const credential = await openShareCredential(binding).catch(() => null);
        if (input.action === 'activate') {
            if (!credential) throw new DatabaseError('RECONNECT', 401);
            await devices.activate({ ...scope, id: binding.id });
        } else {
            if (credential) await post(binding.origin, { action: 'disconnect' }, credential.token);
            await devices.unbind({ ...scope, id: binding.id });
        }
    }
    refreshMaintenance('shareRevocations');
    return { status: 'ok' };
}

export async function readConnection(devices: Devices, scope: Scope) {
    const [all, tasks] = await Promise.all([devices.bindings(scope), devices.tasks(scope)]);
    const pending = tasks.filter(task => task.state === 'revoking');
    const bindings = await Promise.all(
        all.map(async binding => {
            const { id, origin, remoteUserId, remoteOrganizationId, label, active } = binding;
            const grant = await openShareCredential(binding).catch(() => null);
            const waiting = pending.filter(task => task.bindingId === id);
            return {
                id,
                origin,
                remoteUserId,
                remoteOrganizationId,
                label,
                active,
                expiresAt: grant?.expiresAt ?? null,
                pending: waiting.length,
                needsAuth: !grant || waiting.some(task => task.error === 'RECONNECT'),
            };
        }),
    );
    let cloudOrigin: string | null = null;
    try {
        cloudOrigin = cloudShareOrigin();
    } catch {
        // A broken default endpoint must not block managing existing self-hosted grants.
    }
    return { ...scope, cloudOrigin, bindings, target: bindings.find(item => item.active && !item.needsAuth) ?? null, pending: pending.length };
}
