import { fileURLToPath } from 'node:url';
import nextEnv from '@next/env';
import { resetPgliteClient } from '@dory/database/postgres/client/pglite';
import { getDatabaseProvider } from '@dory/database/provider';
import { backfillOrganizationDefaults } from '../lib/demo/organization-defaults';

nextEnv.loadEnvConfig(fileURLToPath(new URL('..', import.meta.url)), process.env.NODE_ENV !== 'production');

try {
    const result = await backfillOrganizationDefaults();
    if (result.failed || result.skipped) process.exitCode = 1;
} finally {
    if (getDatabaseProvider() === 'pglite') await resetPgliteClient();
}
