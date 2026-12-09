// Run with Codex on PATH and a disposable web authority with email verification disabled.
// RBAC_TEST_AUTHORITY=http://127.0.0.1:3187 RBAC_TEST_ELECTRON=/path/to/Dory.app/Contents/MacOS/Dory RBAC_TEST_CLI=/path/to/bin/dory node scripts/acceptance/organization-rbac-clients.mjs
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron, request } from 'playwright';

const run = promisify(execFile);
const authority = process.env.RBAC_TEST_AUTHORITY;
assert.ok(authority && new URL(authority).hostname === '127.0.0.1', 'Supply a disposable local RBAC_TEST_AUTHORITY');
const executable = process.env.RBAC_TEST_ELECTRON;
assert.ok(executable, 'Supply the executable extracted from the release archive in RBAC_TEST_ELECTRON');
const cliExecutable = process.env.RBAC_TEST_CLI;
assert.ok(cliExecutable && path.isAbsolute(cliExecutable), 'Supply an independently installed dory binary in RBAC_TEST_CLI');
const desktopPort = process.env.RBAC_TEST_DESKTOP_PORT ?? '33179';
const desktopOrigin = 'http://127.0.0.1:' + desktopPort;
const id = randomUUID();
const profileId = 'com.dory.rbac.' + id;
const workdir = await mkdtemp(path.join(os.tmpdir(), 'dory-rbac-agent-'));
const account = name => ({ name, email: name.toLowerCase() + '-' + id + '@example.test', password: randomUUID() });
const owner = account('Owner');
const member = account('Member');
const http = () => request.newContext({ baseURL: authority, extraHTTPHeaders: { origin: authority } });
const admin = await http();
const user = await http();
const cliProfile = path.join(workdir, 'cli-profile');
const cliEnv = { ...process.env, DORY_CLOUD_API_URL: authority };
let app, agent, profile, cliRuntime;

async function post(ctx, route, data) {
    const response = await ctx.post(route, { data });
    assert.ok(response.ok(), route + ' returned ' + response.status());
    return response.json();
}
function startAgent(token) {
    const args = [
        '-c',
        'mcp_servers.dory_direct.url=' + JSON.stringify(authority + '/api/mcp'),
        '-c',
        'mcp_servers.dory_direct.bearer_token_env_var="DORY_MCP_TOKEN"',
        '-c',
        'mcp_servers.dory_bridge.command=' + JSON.stringify(cliExecutable),
        '-c',
        'mcp_servers.dory_bridge.args=' + JSON.stringify(['mcp', 'bridge', '--url', authority]),
        '-c',
        'mcp_servers.dory_bridge.env_vars=["DORY_MCP_TOKEN"]',
        'app-server',
    ];
    const proc = spawn('codex', args, { cwd: workdir, env: { ...process.env, CODEX_HOME: workdir, DORY_MCP_TOKEN: token }, stdio: ['pipe', 'pipe', 'ignore'] });
    const closed = new Promise(resolve => proc.once('close', resolve));
    const calls = new Map();
    let nextId = 0;
    const send = msg => proc.stdin.write(JSON.stringify(msg) + '\n');
    const lines = createInterface({ input: proc.stdout });
    lines.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.id != null && !msg.method) calls.get(msg.id)?.(msg);
    });
    const disconnected = () => {
        for (const finish of [...calls.values()]) finish({ error: { message: 'Codex disconnected' } });
    };
    proc.once('exit', disconnected);
    proc.once('error', disconnected);
    const rpc = (method, params) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
            const timeout = setTimeout(() => {
                calls.delete(id);
                reject(new Error(method + ' timed out'));
            }, 60000);
            calls.set(id, msg => {
                clearTimeout(timeout);
                calls.delete(id);
                if (msg.error) reject(new Error(msg.error.message));
                else resolve(msg.result);
            });
            send({ id, method, params });
        });
    return {
        rpc,
        send,
        close: async () => {
            proc.stdin.end();
            proc.kill();
            await closed;
            lines.close();
        },
    };
}
try {
    for (const [ctx, info] of [
        [admin, owner],
        [user, member],
    ])
        await post(ctx, '/api/auth/sign-up/email', info);
    const [org] = await (await admin.get('/api/auth/organization/list')).json();
    const change = (op, data) => post(admin, '/api/auth/organization/' + op, { organizationId: org.id, ...data });
    await change('set-active', {});
    const invitation = await change('invite-member', { email: member.email, role: 'member' });
    await post(user, '/api/auth/organization/accept-invitation', { invitationId: invitation.id });
    await post(user, '/api/auth/organization/set-active', { organizationId: org.id });
    const directory = await admin.get('/api/organization/members', { params: { organizationId: org.id, search: member.email } });
    assert.ok(directory.ok(), 'Member directory returned ' + directory.status());
    const [target] = (await directory.json()).members;
    assert.ok(target, 'Invited member is missing from the directory');
    assert.equal(target.email, member.email);
    const {
        data: { token },
    } = await post(user, '/api/mcp/tokens', { name: 'Codex acceptance', scopes: ['read'] });
    // The isolated beta app id gives this run its own Electron userData and runtime service.
    app = await _electron.launch({
        executablePath: executable,
        env: {
            ...process.env,
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: profileId,
            DORY_PROTOCOL_SCHEME: 'dory-rbac-' + id,
            DORY_APP_BASE_URL: authority,
            DORY_DESKTOP_PORT: desktopPort,
            DORY_MCP_PORT: '33180',
        },
        timeout: 120000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), profileId);
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    const page = await app.firstWindow({ timeout: 120000 });
    await page.waitForURL(url => url.origin === desktopOrigin, { timeout: 120000 });
    const desktop = (route, data) =>
        page.evaluate(
            async ({ route, data }) => {
                const response = await fetch(route, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
                const body = await response.json().catch(() => null);
                return { status: response.status, body };
            },
            { route, data },
        );
    const signin = await desktop('/api/electron/auth/sign-in/email', { email: member.email, password: member.password });
    assert.equal(signin.status, 200, 'Desktop sign-in');
    assert.equal((await desktop('/api/auth/organization/set-active', { organizationId: org.id })).status, 200);
    const synced = await desktop('/api/electron/auth/session');
    assert.equal(synced.body?.user?.id, target.userId, 'Desktop session sync');
    assert.equal(synced.body?.activeOrganizationId, org.id);
    const ticket = JSON.parse(await readFile(path.join(profile, 'desktop-auth-snapshot.json'), 'utf8')).accessTicket;
    assert.ok(ticket);
    // A separate CLI-owned PGlite runtime uses the original ticket without taking Electron's database lock.
    await mkdir(cliProfile, { mode: 0o700 });
    await copyFile(path.join(profile, 'desktop-auth-snapshot.json'), path.join(cliProfile, 'desktop-auth-snapshot.json'));
    cliRuntime = spawn(cliExecutable, ['runtime', 'run', '--data', 'desktop', '--user-data-dir', cliProfile], { cwd: workdir, env: cliEnv, stdio: ['ignore', 'ignore', 'pipe'] });
    await new Promise((resolve, reject) => {
        const startup = createInterface({ input: cliRuntime.stderr });
        const timeout = setTimeout(() => reject(new Error('Independent CLI runtime did not start')), 45000);
        const exited = () => reject(new Error('Independent CLI runtime exited during startup'));
        cliRuntime.once('exit', exited);
        cliRuntime.once('error', reject);
        startup.on('line', line => {
            if (!line.startsWith('Dory Local Runtime listening at ')) return;
            clearTimeout(timeout);
            cliRuntime.off('exit', exited);
            resolve();
        });
        cliRuntime.once('close', () => {
            clearTimeout(timeout);
            startup.close();
        });
    });
    agent = startAgent(token);
    await agent.rpc('initialize', { clientInfo: { name: 'dory-rbac-acceptance', version: '1.0' }, capabilities: { experimentalApi: true } });
    agent.send({ method: 'initialized' });
    const { thread } = await agent.rpc('thread/start', { cwd: workdir, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' });
    const servers = ['dory_direct', 'dory_bridge'];
    // Wait for initial discovery once. Keep the transports and thread alive through every role change.
    for (let i = 0; i < 30; i++) {
        const status = await agent.rpc('mcpServerStatus/list', { threadId: thread.id });
        if (servers.every(name => status.data?.some(server => server.name === name && server.tools?.dory_list_connections))) break;
        if (i === 29) throw new Error('Codex did not discover both Dory transports');
        await delay(500);
    }

    async function runCli(userDataDir) {
        const args = ['action', 'connection.list', '--json', '{}', '--data', 'desktop', '--user-data-dir', userDataDir];
        try {
            const { stdout } = await run(cliExecutable, args, { cwd: workdir, timeout: 45000, env: cliEnv });
            return { exitCode: 0, body: JSON.parse(stdout) };
        } catch (error) {
            if (error.code !== 1 || !error.stdout) throw error;
            return { exitCode: error.code, body: JSON.parse(error.stdout) };
        }
    }

    async function callAgent(server) {
        try {
            return await agent.rpc('mcpServer/tool/call', { threadId: thread.id, server, tool: 'dory_list_connections', arguments: {} });
        } catch (error) {
            return { isError: true, content: [{ type: 'text', text: error.message }] };
        }
    }

    async function probe(stage) {
        const started = performance.now();
        const [electron, embeddedCli, separateCli, ...mcp] = await Promise.all([
            desktop('/api/actions/execute', { actionId: 'connection.list', organizationId: org.id, input: {} }),
            runCli(profile),
            runCli(cliProfile),
            ...servers.map(callAgent),
        ]);
        const allowed = stage === 'Member' || stage === 'Restored';
        if (allowed) {
            assert.equal(electron.status, 200);
            assert.equal(electron.body.ok, true);
            assert.ok(Array.isArray(electron.body.data.connections));
            for (const cli of [embeddedCli, separateCli]) {
                assert.equal(cli.exitCode, 0, cli.body.error?.message);
                assert.equal(cli.body.ok, true);
                assert.ok(Array.isArray(cli.body.data.connections));
            }
            for (const response of mcp) {
                assert.ok(!response.isError);
                assert.ok(Array.isArray(response.structuredContent?.connections));
            }
        } else {
            const code = stage === 'Viewer' ? 'ACTION_FORBIDDEN' : 'FORBIDDEN';
            assert.equal(electron.status, 403);
            assert.equal(electron.body.ok, false);
            assert.equal(electron.body.code, code);
            for (const cli of [embeddedCli, separateCli]) {
                assert.equal(cli.exitCode, 1);
                assert.equal(cli.body.ok, false);
                assert.equal(cli.body.error.status, 403, cli.body.error.message);
                assert.equal(cli.body.error.code, code);
            }
            for (const response of mcp) {
                assert.equal(response.isError, true);
                assert.match(
                    response.content.map(item => item.text).join(' '),
                    stage === 'Viewer' ? /Missing permission connection:read/i : /no longer has access to this organization/i,
                );
            }
        }
        await Promise.all(
            [profile, cliProfile].map(async userDataDir => {
                const list = run(cliExecutable, ['mcp', 'token', 'list', '--data', 'desktop', '--user-data-dir', userDataDir], { cwd: workdir, env: cliEnv, timeout: 45000 });
                if (stage === 'Removed') {
                    await assert.rejects(list, error => error.code === 1 && /Organization access denied/i.test(error.stderr));
                } else {
                    const result = JSON.parse((await list).stdout);
                    assert.equal(result.ok, true);
                    assert.ok(Array.isArray(result.tokens));
                }
            }),
        );
        for (const userDataDir of [profile, cliProfile]) {
            const snapshot = JSON.parse(await readFile(path.join(userDataDir, 'desktop-auth-snapshot.json'), 'utf8'));
            assert.ok(snapshot.accessTicket === ticket, 'Desktop ticket changed during acceptance');
            if (userDataDir === cliProfile) assert.equal(snapshot.access.role, 'member', 'The independent CLI must retain the original Member snapshot');
        }
        console.log(
            stage,
            'connection.list',
            allowed ? 'allowed' : 'denied',
            '(Electron, CLI with Electron, independent CLI runtime, Codex HTTP and stdio),',
            'personal token list',
            stage === 'Removed' ? 'denied' : 'allowed',
            '(' + Math.round(performance.now() - started) + ' ms)',
        );
    }
    await probe('Member');
    await change('update-member-role', { memberId: target.id, role: 'viewer' });
    await probe('Viewer');
    // Establish a working credential again so removal has its own independent positive control.
    await change('update-member-role', { memberId: target.id, role: 'member' });
    await probe('Restored');
    await change('remove-member', { memberIdOrEmail: target.id });
    await probe('Removed');
} finally {
    await agent?.close();
    if (cliRuntime && cliRuntime.exitCode === null && cliRuntime.signalCode === null) {
        const stopped = once(cliRuntime, 'exit');
        cliRuntime.kill();
        await stopped;
    }
    await app?.close().catch(() => {});
    await Promise.all([admin.dispose(), user.dispose()]);
    if (profile && path.basename(profile) === profileId) await rm(profile, { recursive: true, force: true });
    await rm(workdir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
