import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { PostgresReportAutomationRepository } from '../../src/postgres/impl/report-automation';

type Claim = Awaited<ReturnType<PostgresReportAutomationRepository['claim']>>;
const url = process.env.REPORT_TEST_POSTGRES_URL;
const at = new Date('2026-07-01T09:00:01Z');

// Both clients reach a barrier before asking PostgreSQL for the same job.
// The workers deliberately exit after claiming, without closing the occurrence.
async function race(database: string, sending: boolean): Promise<NonNullable<Claim>> {
    const children = [1, 2].map(() =>
        fork(new URL(import.meta.url), ['--claim'], {
            env: { ...process.env, REPORT_TEST_POSTGRES_URL: database },
            execArgv: ['--import', 'tsx'],
            serialization: 'advanced',
        }),
    );
    try {
        const receive = (child: (typeof children)[number]) =>
            Promise.race([
                once(child, 'message').then(([message]) => message),
                once(child, 'exit').then(([code]) => {
                    throw new Error('Report worker exited early: ' + code);
                }),
            ]);
        const done = children.map(child => once(child, 'exit'));
        await Promise.all(children.map(receive));
        const claims = (await Promise.all(
            children.map(child => {
                const result = receive(child);
                child.send(sending);
                return result;
            }),
        )) as Claim[];
        for (const [code] of await Promise.all(done)) assert.equal(code, 0);
        const winners = claims.filter(c => c !== null);
        assert.equal(winners.length, 1);
        return winners[0]!;
    } finally {
        for (const child of children) if (child.exitCode === null) child.kill();
    }
}

if (process.argv[2] === '--claim' && process.send && url) {
    const pool = new Pool({ connectionString: url });
    await pool.query('SELECT 1');
    const go = once(process, 'message');
    process.send('ready');
    const [sending] = await go;
    const repo = new PostgresReportAutomationRepository(drizzle(pool));
    const claim = await repo.claim(at);
    if (claim && sending) await repo.markSending(claim, at);
    await pool.end();
    process.send(claim);
    process.disconnect!();
} else {
    test('independent report workers fence interrupted reads and do not resend a delivery with an unknown receipt', { skip: !url, timeout: 60000 }, async () => {
        const admin = new Pool({ connectionString: url });
        const database = 'report_replicas_' + randomUUID().replaceAll('-', '');
        const connection = new URL(url!);
        connection.pathname = '/' + database;
        const pool = new Pool({ connectionString: connection.href });
        try {
            await admin.query('CREATE DATABASE ' + database);
            try {
                for (const migration of readMigrationFiles({ migrationsFolder: new URL('../../src/postgres/migrations', import.meta.url).pathname }))
                    await pool.query(migration.sql.join('\n'));
                await pool.query("INSERT INTO work_documents (id,organization_id,user_id,creation_key,title,scope,content) VALUES ('doc','org','owner','key','Report','{}','{}')");
                const repo = new PostgresReportAutomationRepository(drizzle(pool));
                const viewer = { organizationId: 'org', userId: 'owner' };
                const options = {
                    ...viewer,
                    documentId: 'doc',
                    name: 'Daily',
                    cadence: { frequency: 'daily' as const, hour: 9, minute: 0, weekday: 0, zone: 'UTC' },
                    now: new Date(+at - 5000),
                };
                const refresh = await repo.create({ ...options, plan: { kind: 'refresh', revision: 1, bindings: [] } });
                const abandoned = await race(connection.href, false);
                assert.equal(abandoned.job.id, refresh.id);
                assert.equal(await repo.claim(new Date(+at + 88000)), null);
                const takeover = new Date(+at + 95000);
                const replacement = await repo.claim(takeover);
                assert.ok(replacement);
                assert.equal(replacement.run.id, abandoned.run.id);
                await assert.rejects(repo.finish(abandoned, { state: 'accepted' }, takeover));
                await repo.finish(replacement, { state: 'accepted', revision: 1 }, takeover);
                const delivery = await repo.create({
                    ...options,
                    plan: {
                        kind: 'delivery',
                        shareId: 'grant',
                        revision: 1,
                        grantRevision: 1,
                        channel: 'inbox',
                        template: '',
                        formats: ['link'],
                        follow: false,
                        groupApproved: false,
                    },
                });
                const lost = await race(connection.href, true);
                assert.equal(lost.job.id, delivery.id);
                assert.equal(await repo.claim(takeover), null);
                const paused = await repo.get({ ...viewer, id: delivery.id });
                assert.equal(paused.state, 'paused');
                assert.equal(paused.reason, 'unknown');
                await assert.rejects(repo.finish(lost, { state: 'accepted' }, takeover));
                const jobs = await repo.list(viewer);
                assert.deepEqual(jobs.flatMap(job => job.runs.map(run => run.state)).sort(), ['accepted', 'unknown']);
            } finally {
                await pool.end();
                await admin.query('DROP DATABASE ' + database);
            }
        } finally {
            await admin.end();
        }
    });
}
