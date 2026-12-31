import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import { drizzle as pglite } from 'drizzle-orm/pglite';
import { migrate as migrateLite } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';
import type { PostgresDBClient } from '@dory/shared';
import { PostgresAiUsageRepository } from '../../src/postgres/impl/ai-usage';

const secret = 'SYNTHETIC-PRIVATE-MARKER';
const payload = {
    raw: { query: secret },
    inputTokens: 7,
    outputTokens: 2,
    totalTokens: 9,
    inputTokenDetails: { noCacheTokens: 2, cacheWriteTokens: secret, query: secret },
    outputTokenDetails: { reasoningTokens: 1, textTokens: -4, raw: [secret] },
    diagnostics: { steps: 3, retryCount: 2, modelRetryCount: 1, toolNames: ['sqlRunner', secret, 'sqlRunner'], finishReason: 'stop', error: secret },
};
const filtered = {
    inputTokens: 7,
    outputTokens: 2,
    totalTokens: 9,
    inputTokenDetails: { noCacheTokens: 2 },
    outputTokenDetails: { reasoningTokens: 1 },
    diagnostics: { steps: 3, retryCount: 2, modelRetryCount: 1, toolNames: ['sqlRunner'], finishReason: 'stop' },
};

async function legacyWrite(db: PostgresDBClient, key: string, org: string, error: boolean) {
    await db.execute(sql`
        INSERT INTO ai_usage_traces (id,request_id,organization_id,redacted,input_text,output_text,input_json,output_json)
        VALUES (${key},${key},${org},${!error},${secret},${secret},${JSON.stringify(payload)},${JSON.stringify(payload)})
        ON CONFLICT (request_id) DO UPDATE SET input_text = ${secret}, output_json = ${JSON.stringify(payload)}, redacted = false
    `);
    await db.execute(sql`
        INSERT INTO ai_usage_events (id,request_id,organization_id,user_id,model,provider,feature,trace_id,span_id,status,error_code,error_message,
            input_tokens,output_tokens,total_tokens,cached_input_tokens,reasoning_tokens,cost_micros,latency_ms,from_cache,usage_json)
        VALUES (${key},${key},${org},'alice','fixture','test','chat','trace','span',${error ? 'error' : 'ok'},${error ? 'TIMEOUT' : secret},${secret},
            7,2,9,5,1,85,37,true,${JSON.stringify(payload)})
        ON CONFLICT (request_id) DO UPDATE SET error_message = ${secret}, usage_json = ${JSON.stringify(payload)}
    `);
}

async function businessSnapshot(db: PostgresDBClient) {
    const { rows } = await db.execute(sql`
        SELECT m.parts, w.title, w.content, a.encrypted_input, a.status, a.fingerprint
        FROM chat_messages m CROSS JOIN work_documents w CROSS JOIN work_action_approvals a
    `);
    assert.equal(rows.length, 1);
    return rows;
}

async function assertSafe(db: PostgresDBClient, count: number) {
    const traces = (await db.execute(sql`SELECT * FROM ai_usage_traces`)).rows;
    const events = (await db.execute(sql`SELECT * FROM ai_usage_events`)).rows;
    assert.equal(traces.length, count);
    assert.equal(events.length, count);
    assert.ok(!JSON.stringify({ traces, events }).includes(secret));
    for (const trace of traces) {
        assert.equal(trace.redacted, true);
        for (const key of ['input_text', 'output_text', 'input_json', 'output_json']) assert.equal(trace[key], null);
    }
    for (const event of events) {
        assert.equal(event.error_message, null);
        assert.equal(event.error_code, event.status === 'error' ? 'TIMEOUT' : 'MODEL_ERROR');
        assert.deepEqual(event.usage_json, filtered);
    }
}

for (const engine of ['pglite', 'postgres'] as const) {
    const adminUrl = process.env.DORY_TEST_AI_USAGE_POSTGRES_ADMIN_URL;
    test(engine + ' purges trace content transactionally, protects usage and rejects legacy writeback', { skip: engine === 'postgres' && !adminUrl }, async t => {
        const dir = await mkdtemp(join(tmpdir(), 'dory-ai-upgrade-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const current = new URL('../../src/' + engine + '/migrations', import.meta.url).pathname;
        const journal = JSON.parse(await readFile(join(current, 'meta', '_journal.json'), 'utf8'));
        const index = journal.entries.findIndex((entry: { tag: string }) => entry.tag === '0086_ai_usage_privacy');
        assert.ok(index > 0);
        journal.entries = journal.entries.slice(0, index);
        await mkdir(join(dir, 'meta'));
        await writeFile(join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
        await Promise.all(journal.entries.map(({ tag }: { tag: string }) => copyFile(join(current, tag + '.sql'), join(dir, tag + '.sql'))));

        const run = async (db: PostgresDBClient, migrate: (folder: string) => Promise<void>) => {
            await migrate(dir);
            await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified) VALUES ('alice','Alice','alice@example.test',true)`);
            await db.execute(sql`INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Fixture','alice')`);
            await db.execute(sql`INSERT INTO chat_sessions (id,organization_id,user_id,type,updated_at) VALUES ('session','org','alice','chat',now())`);
            await db.execute(sql`INSERT INTO chat_messages (id,organization_id,session_id,user_id,role,parts)
                VALUES ('message','org','session','alice','user','[{"type":"text","text":"original message"}]')`);
            await db.execute(sql`INSERT INTO work_documents (id,organization_id,user_id,creation_key,title,scope,content)
                VALUES ('report','org','alice','unique','Original report','{}','{"markdown":"Original content"}')`);
            await db.execute(sql`INSERT INTO works (work_id,organization_id,user_id) VALUES ('work','org','alice')`);
            await db.execute(sql`INSERT INTO work_action_approvals (id,session_id,organization_id,user_id,work_id,request_id,action_id,fingerprint,encrypted_input,status)
                VALUES ('approval','session','org','alice','work','request','execute','hash','fixture-ciphertext','pending')`);
            await legacyWrite(db, 'a', 'org', false);
            await legacyWrite(db, 'b', 'other', true);
            const repo = new PostgresAiUsageRepository();
            await repo.init(db);
            const inspect = async () => {
                const { items } = await repo.listEvents({ organizationId: 'org', includeTrace: true });
                assert.equal(items.length, 1);
                assert.equal(items[0]?.trace, null);
                assert.deepEqual(items[0]?.usageJson, filtered);
                assert.ok(!JSON.stringify(items).includes(secret));
                return items;
            };
            const before = await inspect();
            const quota = () => repo.getMonthlyTokenUsage({ organizationId: 'org', from: '2000-01-01', to: '2099-01-01' });
            assert.equal(Number(await quota()), 9);
            const business = await businessSnapshot(db);

            // Interrupt after both guards have been installed. The first UPDATE
            // must also roll back so a subsequent migration can retry in place.
            await db.execute(sql`CREATE FUNCTION fail_upgrade() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'interrupted'; END; $$`);
            await db.execute(sql`CREATE TRIGGER fail_upgrade BEFORE UPDATE ON ai_usage_events FOR EACH ROW EXECUTE FUNCTION fail_upgrade()`);
            await assert.rejects(migrate(current), /UPDATE ai_usage_events/);
            assert.equal((await db.execute(sql`SELECT input_text FROM ai_usage_traces LIMIT 1`)).rows[0]?.input_text, secret);
            await db.execute(sql`DROP TRIGGER fail_upgrade ON ai_usage_events`);
            await migrate(current);
            await migrate(current);
            assert.deepEqual(await inspect(), before);
            assert.equal(Number(await quota()), 9);
            assert.deepEqual(await businessSnapshot(db), business);
            await assertSafe(db, 2);
            await legacyWrite(db, 'a', 'org', false);
            await legacyWrite(db, 'c', 'another', false);
            await assertSafe(db, 3);
            await repo.writeTrace({ requestId: 'new', inputText: secret });
            await repo.writeEvent({ requestId: 'new', organizationId: 'new', usageJson: payload, errorMessage: secret, errorCode: secret });
            await repo.writeEvent({ requestId: 'new', organizationId: 'new', usageJson: payload, errorMessage: secret, errorCode: secret });
            assert.equal((await db.execute(sql`SELECT count(*)::integer AS n FROM ai_usage_traces`)).rows[0]?.n, 3);
            const { rows } = await db.execute(sql`SELECT * FROM ai_usage_events WHERE request_id='new'`);
            assert.deepEqual(rows[0]?.usage_json, filtered);
            assert.ok(!JSON.stringify(rows).includes(secret));
        };
        if (engine === 'pglite') {
            const client = new PGlite();
            t.after(() => client.close());
            const db = pglite(client);
            return run(db as unknown as PostgresDBClient, migrationsFolder => migrateLite(db, { migrationsFolder }));
        }
        // The application DATABASE_URL is never a target. The admin connection
        // only creates and drops this test's randomly named private database.
        const admin = new Pool({ connectionString: adminUrl });
        const name = 'dory_test_' + randomUUID().replaceAll('-', '');
        const target = new URL(adminUrl!);
        target.pathname = '/' + name;
        try {
            await admin.query('CREATE DATABASE ' + name);
            const pool = new Pool({ connectionString: target.toString() });
            try {
                const db = postgres(pool);
                await run(db as unknown as PostgresDBClient, migrationsFolder => migratePostgres(db, { migrationsFolder }));
            } finally {
                await pool.end();
                await admin.query('DROP DATABASE ' + name);
            }
        } finally {
            await admin.end();
        }
    });
}
