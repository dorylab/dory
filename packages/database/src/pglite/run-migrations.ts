import { is } from 'drizzle-orm';
import { PgDialect, PgSession, type PgQueryResultHKT } from 'drizzle-orm/pg-core';

import { translateDatabase } from '../i18n';
import migrations from './migrations.json';

// The public migrator reads SQL from disk. Electron and CLI ship a compiled journal.
export async function runPgliteMigrations(db: object) {
    if (!('dialect' in db && is(db.dialect, PgDialect) && 'session' in db && is(db.session, PgSession<PgQueryResultHKT>))) {
        throw new Error(translateDatabase('Database.Errors.PgliteInvalidInstance'));
    }
    await db.dialect.migrate(migrations, db.session, { migrationsFolder: './migrations', migrationsTable: 'drizzle_migrations' });
}
