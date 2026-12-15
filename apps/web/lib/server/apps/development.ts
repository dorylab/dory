import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createAppSample } from '@dory/drivers/connection-app/sample';
import { viewConfig, type ConnectionAppView, type ViewState } from '@getdory/app-protocol';

import type { AppViewStore } from './connection-operations';

// Accepted only on authenticated Desktop opens. The grant ID is minted by main,
// never supplied by the project, and rotates when changing the data binding.
export const developmentGrant = z.strictObject({ id: z.uuid(), reader: z.boolean(), config: viewConfig.optional() });
export type DevelopmentGrant = z.infer<typeof developmentGrant>;

function createSpace(grant: DevelopmentGrant) {
    const initial: ConnectionAppView = {
        id: grant.id,
        name: grant.config?.source.table ?? 'Sample Events',
        version: 1,
        config: grant.config ?? {
            source: { database: 'sample', table: 'events' },
            timeField: 'timestamp',
            timeUnit: 'native',
            message: 'message',
            severity: 'severity',
            service: 'service',
            traceId: 'trace_id',
            uniqueId: 'id',
            attributes: ['attributes'],
        },
    };
    const views = new Map([[initial.id, initial]]);
    const states = new Map<string, ViewState>();
    const writable = !grant.config && !grant.reader;
    const store: AppViewStore = {
        async listViews() {
            return [...views.values()];
        },
        async view(_, id) {
            return views.get(id);
        },
        async viewState(_, _user, id) {
            return states.get(id) ?? {};
        },
        async saveViewState(_, _user, id, state) {
            states.set(id, state);
        },
        async createView(_, _user, params) {
            if (!writable || views.size >= 64 || [...views.values()].some(v => v.name === params.name)) throw new Error('CONFLICT');
            const view = { ...params, id: randomUUID(), version: 1 };
            views.set(view.id, view);
            return view;
        },
        async updateView(_, input) {
            if (!writable || views.get(input.id)?.version !== input.version) throw new Error('CONFLICT');
            const view = { ...input, version: input.version + 1 };
            views.set(view.id, view);
            return view;
        },
        async removeView(_, { id, version }) {
            if (!writable || views.get(id)?.version !== version) return false;
            states.delete(id);
            return views.delete(id);
        },
    };
    return { store, sample: grant.config ? undefined : createAppSample(), references: 0, timer: undefined as NodeJS.Timeout | undefined };
}

const spaces = new Map<string, ReturnType<typeof createSpace>>();
export function acquireDevelopmentSpace(grant: DevelopmentGrant, owner: string, app: string, connection: string) {
    const key = JSON.stringify([owner, app, connection, grant]);
    const space = spaces.get(key) ?? createSpace(grant);
    spaces.set(key, space);
    clearTimeout(space.timer);
    space.references++;
    function release() {
        if (--space.references) return;
        // Keep transient views across the iframe's teardown/reopen interval.
        space.timer = setTimeout(() => {
            spaces.delete(key);
            void space.sample?.then(sample => sample.dispose()).catch(() => {});
        }, 5000);
        space.timer.unref();
    }
    return { grant, store: space.store, sample: space.sample, release };
}
