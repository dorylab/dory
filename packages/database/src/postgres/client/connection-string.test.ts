import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePostgresConnectionString } from './connection-string';

test('Postgres SSL aliases retain full verification, credentials and connection options', () => {
    const base = 'postgresql://user:p%40ss%2Fword@db.example.com:5432/app';
    for (const mode of ['prefer', 'require', 'verify-ca']) {
        const input = `${base}?sslmode=${mode}&channel_binding=require&options=-c%20search_path%3Dapp`;
        const url = new URL(normalizePostgresConnectionString(input));
        assert.equal(url.searchParams.get('sslmode'), 'verify-full');
        assert.equal(url.searchParams.get('channel_binding'), 'require');
        assert.equal(url.searchParams.get('options'), '-c search_path=app');
        url.search = '';
        assert.equal(url.href, base);
    }
});

test('explicit libpq compatibility, other SSL settings and socket paths pass through unchanged', () => {
    const base = 'postgres://localhost/app';
    for (const query of ['', '?sslmode=disable', '?sslmode=verify-full', '?sslmode=no-verify', '?sslmode=require&uselibpqcompat=true', '?sslmode=require&sslmode=disable']) {
        assert.equal(normalizePostgresConnectionString(base + query), base + query);
    }
    assert.equal(normalizePostgresConnectionString('/var/run/postgresql app'), '/var/run/postgresql app');
});
