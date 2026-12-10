import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { Client } from 'pg';

const fixtures = `
INSERT INTO "user"(id,name,email,email_verified) VALUES ('a','A','a@example.test',true),('b','B','b@example.test',true);
INSERT INTO organizations(id,name,owner_user_id) VALUES ('org','Organization','a');
INSERT INTO members(id,organization_id,user_id,role) VALUES ('a','org','a','owner'),('b','org','b','member');
`;

for (const provider of ['pglite', 'postgres'] as const) {
    for (const upgrade of [false, true]) {
        test(
            provider + (upgrade ? ' upgrades an existing organization' : ' creates a new organization'),
            { skip: provider === 'postgres' && !process.env.RBAC_TEST_POSTGRES_URL },
            async () => {
                // PostgreSQL tests require an empty disposable database. Roll back all DDL and fixtures.
                const pg = provider === 'postgres' ? new Client({ connectionString: process.env.RBAC_TEST_POSTGRES_URL }) : null;
                const lite = pg ? null : new PGlite();
                if (pg) await pg.connect();
                const exec = async (sql: string) => (pg ? pg.query(sql) : lite!.exec(sql));
                const checkpoint = async (sql: string) => {
                    await exec('SAVEPOINT rejected_operation');
                    await assert.rejects(exec(sql));
                    await exec('ROLLBACK TO SAVEPOINT rejected_operation');
                };
                const dir = new URL('../../src/' + provider + '/migrations/', import.meta.url);
                try {
                    await exec('BEGIN');
                    const journal = JSON.parse(await readFile(new URL('meta/_journal.json', dir), 'utf8')) as { entries: { tag: string }[] };
                    for (const { tag } of journal.entries) {
                        if (upgrade && tag === '0060_organization_roles') await exec(fixtures);
                        if (upgrade && tag === '0062_feature_permissions') {
                            await exec(`INSERT INTO organization_roles(id,organization_id,role,permission) VALUES
                                ('legacy','org','legacy','{"workspace":["read"],"member":["update"],"sql":["write"]}'),
                                ('directory','org','directory','{"workspace":["write"],"knowledge":["read","write"]}'),
                                ('empty','org','empty','{}')`);
                        }
                        await exec(await readFile(new URL(tag + '.sql', dir), 'utf8'));
                    }
                    if (upgrade) {
                        await exec(`DO $$ BEGIN
                            IF (SELECT permission::jsonb FROM organization_roles WHERE id='legacy') IS DISTINCT FROM
                                '{"workspace":["read"],"work":["read"],"report":["read"],"artifact":["read"],"comparison":["read"],"runHistory":["read"],"member":["update"],"sql":["write"]}'::jsonb
                                OR (SELECT permission::jsonb->'knowledge' FROM organization_roles WHERE id='directory') IS DISTINCT FROM '["read","write","organize"]'::jsonb
                                OR (SELECT permission::jsonb->'runHistory' FROM organization_roles WHERE id='directory') IS DISTINCT FROM '[]'::jsonb
                                OR (SELECT permission::jsonb FROM organization_roles WHERE id='empty') IS DISTINCT FROM '{}'::jsonb
                            THEN RAISE EXCEPTION 'Incorrect legacy feature grants'; END IF;
                        END $$`);
                    } else await exec(fixtures);
                    await exec("UPDATE members SET role='dataAnalyst' WHERE id='b'");
                    await exec("INSERT INTO invitation(id,email,organization_id,role,status,expires_at,inviter_id) VALUES ('analyst-invite','analyst@example.test','org','dataAnalyst','pending',now()+interval '1 day','a')");
                    await checkpoint("INSERT INTO organization_roles(id,organization_id,role,permission) VALUES ('shadow','org','dataAnalyst','{}')");
                    await exec("INSERT INTO organization_roles(id,organization_id,role,permission) VALUES ('r','org','analyst','{}')");
                    await exec("UPDATE members SET role='analyst' WHERE id='b'");
                    await checkpoint("DELETE FROM organization_roles WHERE id='r'");
                    await checkpoint("UPDATE members SET role='missing' WHERE id='b'");
                    await checkpoint("UPDATE members SET role='viewer,admin' WHERE id='b'");
                    await exec(
                        "UPDATE members SET role='admin' WHERE id='a'; UPDATE members SET role='owner' WHERE id='b'; UPDATE organizations SET owner_user_id='b'; SET CONSTRAINTS ALL IMMEDIATE",
                    );
                    await checkpoint("DELETE FROM members WHERE id='b'");
                    await exec(
                        "INSERT INTO invitation(id,email,organization_id,role,status,expires_at,inviter_id) VALUES ('invite','new@example.test','org','analyst','pending',now()+interval '1 day','b')",
                    );
                    await checkpoint("DELETE FROM organization_roles WHERE id='r'");
                    await exec("UPDATE invitation SET expires_at=now()-interval '1 day'; DELETE FROM organization_roles WHERE id='r'");
                } finally {
                    await exec('ROLLBACK');
                    await pg?.end();
                    await lite?.close();
                }
            },
        );
    }
}
