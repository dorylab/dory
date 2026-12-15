import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import type { PostgresDBClient } from '@dory/shared';
import { type SourcePolicy, coversSourcePolicy } from '@dory/shared/types/source-scope';
import { PostgresOrganizationsRepository } from '@dory/database/postgres/impl/organization';
import { grantFor, grantRows, policyFromGrants } from '../../app/(app)/[organization]/settings/roles/source-grants';
import migrations from '../../../../packages/database/src/pglite/migrations.json' with { type: 'json' };

test('role scopes respect Team boundaries, match selectors dynamically and revoke access to historical data', async () => {
    // The optional URL points at a fresh, disposable database dedicated to this suite.
    const postgres = process.env.DORY_TEST_SOURCE_SCOPE_DATABASE ? new Pool({ connectionString: process.env.DORY_TEST_SOURCE_SCOPE_DATABASE }) : null;
    const local = postgres ? null : await PGlite.create();
    const exec = async (sql: string) => {
        if (postgres) await postgres.query(sql);
        else await local!.exec(sql);
    };

    const repoClient = postgres ? drizzlePg(postgres) : drizzle(local!);
    const journal = JSON.parse(await readFile('../../packages/database/src/postgres/migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    const batches = postgres
        ? await Promise.all(
              journal.entries.map(async e => ({
                  sql: (await readFile('../../packages/database/src/postgres/migrations/' + e.tag + '.sql', 'utf8')).split('--> statement-breakpoint'),
              })),
          )
        : migrations;
    const roleIndex = journal.entries.findIndex(migration => migration.tag === '0063_role_source_access');
    assert.ok(roleIndex >= 0);
    try {
        for (const migration of batches.slice(0, roleIndex)) {
            await exec(migration.sql.join('\n'));
        }
        await exec(`
            INSERT INTO "user"(id,name,email,email_verified) VALUES ('owner','Owner','owner@example.test',true), ('analyst','Analyst','analyst@example.test',true);
            INSERT INTO organizations(id,name,owner_user_id) VALUES ('team','Team','owner');
            INSERT INTO members(id,organization_id,user_id,role) VALUES ('m1','team','owner','owner'),('m2','team','analyst','member');
            INSERT INTO connections(id,organization_id,name,type,engine,environment,updated_at) VALUES
                ('dev','team','Development','sqlite','sqlite','dev',now()), ('prod','team','Production','sqlite','sqlite','prod',now()),
                ('other','team','Unlabelled','sqlite','sqlite','prod',now());
        `);
        for (const migration of batches.slice(roleIndex)) for (const statement of migration.sql) await exec(statement);
        const repo = new PostgresOrganizationsRepository();
        await repo.init(repoClient as unknown as PostgresDBClient);
        assert.equal((await repo.resolveAccess('team', 'analyst'))?.sourceScope, null);
        await exec("INSERT INTO organizations(id,name,owner_user_id) VALUES ('new','New','owner')");
        assert.deepEqual(await repo.getSourcePolicy('new', 'member'), { mode: 'none' });
        await exec("INSERT INTO members(id,organization_id,user_id,role) VALUES ('m3','new','owner','owner')");
        await assert.rejects(repo.changeSourceAccess('team', 'analyst', { action: 'createTag', name: 'No' }), /administrator/);
        await repo.changeSourceAccess('team', 'owner', { action: 'createTag', name: 'Finance' });
        const [tag] = (await repo.sourceDirectory('team')).tags;
        await repo.changeSourceAccess('team', 'owner', { action: 'assignTags', connectionId: 'prod', tagIds: [tag.id] });
        const policy: SourcePolicy = {
            mode: 'rules',
            rules: [
                { level: 'write', connectionIds: [], environments: ['dev'], tagIds: [] },
                { level: 'read', connectionIds: [], environments: ['prod'], tagIds: [tag.id] },
            ],
        };
        await assert.rejects(repo.changeSourceAccess('new', 'owner', { action: 'policy', role: 'member', policy }));
        await assert.rejects(repo.changeSourceAccess('new', 'owner', { action: 'assignTags', connectionId: 'prod', tagIds: [tag.id] }));
        await repo.changeSourceAccess('team', 'owner', { action: 'policy', role: 'member', policy });
        assert.deepEqual((await repo.resolveAccess('team', 'analyst'))?.sourceScope, { read: ['dev', 'prod'], write: ['dev'] });
        assert.equal((await repo.resolveAccess('team', 'owner'))?.sourceScope, null);
        assert.equal(coversSourcePolicy(policy, { mode: 'all' }), false);
        const visible = async (ids: string[]) => {
            const query = 'SELECT dory_history_visible($1,$2,$3::text[]) AS visible';
            const args = ['team', 'analyst', ids];
            const result = postgres ? await postgres.query<{ visible: boolean }>(query, args) : await local!.query<{ visible: boolean }>(query, args);
            return result.rows[0].visible;
        };
        assert.equal(await visible([]), false);
        assert.equal(await visible(['dev', 'prod']), true);
        assert.equal(await visible(['dev', 'other']), false);
        await repo.changeSourceAccess('team', 'owner', { action: 'deleteTag', id: tag.id });
        assert.equal(await visible(['dev', 'prod']), false);
        assert.deepEqual((await repo.resolveAccess('team', 'analyst'))?.sourceScope, { read: ['dev'], write: ['dev'] });
        await repo.changeSourceAccess('team', 'owner', { action: 'createTag', name: 'Finance' });
        assert.equal(await visible(['prod']), false);

        await exec("INSERT INTO organization_roles(id, organization_id, role, permission) VALUES ('role-1','team','custom-analyst','{}')");
        const initialGrant = { action: 'policy', role: 'custom-analyst', roleId: 'role-1', policy: { mode: 'all' } } as const;
        assert.deepEqual(await repo.getSourcePolicy('team', 'custom-analyst'), { mode: 'none' });
        await repo.changeSourceAccess('team', 'owner', initialGrant);
        const permission = { data: ['read'] } as const;
        const sourceGrant = policyFromGrants(false, [grantFor('connectionIds', 'dev', 'read')]);
        await repo.changeSourceAccess('team', 'owner', { ...initialGrant, policy: sourceGrant, permission });
        await assert.rejects(
            repo.changeSourceAccess('team', 'owner', { ...initialGrant, permission: {}, policy: policyFromGrants(false, [grantFor('connectionIds', 'missing', 'read')]) }),
        );
        assert.deepEqual(JSON.parse((await repo.getRole('team', 'custom-analyst'))!.permission), permission);
        assert.deepEqual(await repo.getSourcePolicy('team', 'custom-analyst'), sourceGrant);
        await assert.rejects(repo.changeSourceAccess('team', 'owner', { ...initialGrant, permission: { billing: ['manage'] } }));
        await assert.rejects(repo.changeSourceAccess('team', 'owner', { ...initialGrant, role: 'member', permission }));
        await exec("DELETE FROM organization_roles WHERE id = 'role-1'");
        await exec("INSERT INTO organization_roles(id, organization_id, role, permission) VALUES ('role-2','team','custom-analyst','{}')");
        await assert.rejects(repo.changeSourceAccess('team', 'owner', initialGrant), /Unknown role/);
        assert.deepEqual(await repo.getSourcePolicy('team', 'custom-analyst'), { mode: 'none' });

        const grants = [grantFor('connectionIds', 'other', 'read'), grantFor('environments', 'shared', 'write')];
        const objectPolicy = policyFromGrants(false, grants);
        await repo.changeSourceAccess('team', 'owner', { action: 'policy', role: 'member', policy: objectPolicy });
        assert.deepEqual(grantRows(await repo.getSourcePolicy('team', 'member')), grants);
        for (const [environment, writable] of [
            ['', false],
            ['shared', true],
            ['dev', false],
        ] as const) {
            await exec(`UPDATE connections SET environment = '${environment}' WHERE id = 'other'`);
            assert.deepEqual((await repo.resolveAccess('team', 'analyst'))?.sourceScope, { read: ['other'], write: writable ? ['other'] : [] });
            assert.equal(await visible(['other']), true);
        }
    } finally {
        if (postgres) await postgres.end();
        else await local!.close();
    }
});

test('editing grants keeps compound conditions intact and combines only independent objects', () => {
    const legacy = { ...grantFor('environments', 'dev', 'write'), connectionIds: ['one', 'two'] };
    const original: SourcePolicy = {
        mode: 'rules',
        rules: [{ ...grantFor('connectionIds', 'one', 'read'), connectionIds: ['one', 'two'] }, legacy, grantFor('connectionIds', 'two', 'write')],
    };
    const rows = grantRows(original);
    assert.deepEqual(rows, [grantFor('connectionIds', 'one', 'read'), grantFor('connectionIds', 'two', 'write'), legacy]);
    assert.deepEqual(grantRows(policyFromGrants(false, [...rows, grantFor('tagIds', 'finance', 'read')])), [...rows, grantFor('tagIds', 'finance', 'read')]);
    assert.deepEqual(policyFromGrants(false, []), { mode: 'none' });
    assert.deepEqual(policyFromGrants(true, rows), { mode: 'all' });
    const many = Array.from({ length: 501 }, (_, i) => grantFor('connectionIds', String(i), 'read'));
    const compact = policyFromGrants(false, many);
    assert.ok(compact.mode === 'rules');
    assert.deepEqual(
        compact.rules.map(rule => rule.connectionIds.length),
        [500, 1],
    );
    assert.deepEqual(grantRows(compact), many);
});
