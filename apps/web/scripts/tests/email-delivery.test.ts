import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { SMTPServer } from 'smtp-server';

import { createEmailSender } from '../../lib/email';

const message = { to: 'user@example.test', subject: 'Test delivery', text: 'Plain email', html: '<p>HTML email</p>' };
const smtpEnv = { EMAIL_PROVIDER: 'smtp', EMAIL_FROM: 'Dory <mail@example.test>', SMTP_HOST: '127.0.0.1' };

test('email configuration is checked only when sending', async () => {
    const unconfigured = createEmailSender({});
    await assert.rejects(unconfigured(message), /RESEND_API_KEY/);
    for (const [env, expected] of [
        [{ EMAIL_PROVIDER: 'invalid' }, /EMAIL_PROVIDER/],
        [{ RESEND_API_KEY: 'malformed\nsecret' }, /^Error: Invalid RESEND_API_KEY$/],
        [{ ...smtpEnv, EMAIL_FROM: '' }, /EMAIL_FROM/],
        [{ ...smtpEnv, SMTP_HOST: '' }, /SMTP_HOST/],
        [{ ...smtpEnv, SMTP_SECURITY: 'invalid' }, /SMTP_SECURITY/],
        [{ ...smtpEnv, SMTP_PORT: '65536' }, /SMTP_PORT/],
        [{ ...smtpEnv, SMTP_USER: 'mailer' }, /SMTP_USER and SMTP_PASS/],
        [{ ...smtpEnv, SMTP_PASS: 'private' }, /SMTP_USER and SMTP_PASS/],
    ] as const) {
        await assert.rejects(createEmailSender(env)(message), expected);
    }
});

test('SMTP submits both formats, reports refusals and never downgrades required STARTTLS', async () => {
    const received: string[] = [];
    const server = new SMTPServer({
        disabledCommands: ['STARTTLS'],
        authOptional: true,
        allowInsecureAuth: true,
        onAuth(_auth, _session, done) {
            done(new Error('sensitive upstream response'));
        },
        onRcptTo(address, _session, done) {
            done(address.address === message.to ? null : new Error('recipient rejected'));
        },
        onData(stream, _session, done) {
            const chunks: Buffer[] = [];
            stream.on('data', chunk => chunks.push(chunk));
            stream.on('end', () => {
                received.push(Buffer.concat(chunks).toString());
                done();
            });
        },
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { ...smtpEnv, SMTP_PORT: String((server.server.address() as AddressInfo).port) };
    const send = createEmailSender({ ...env, SMTP_SECURITY: 'none' });
    try {
        await send(message);
        assert.match(received[0], /From: Dory <mail@example.test>/);
        assert.match(received[0], /To: user@example.test/);
        assert.match(received[0], /Content-Type: multipart\/alternative/);
        assert.ok(received[0].includes(message.text) && received[0].includes(message.html));
        await assert.rejects(send({ ...message, to: 'rejected@example.test' }), /EENVELOPE/);
        await assert.rejects(createEmailSender({ ...env, SMTP_SECURITY: 'none', SMTP_USER: 'user', SMTP_PASS: 'private' })(message), /EAUTH/);
        await assert.rejects(createEmailSender(env)(message), /ETLS/);
        assert.equal(received.length, 1);
        await send({ ...message, attachments: [{ filename: 'report.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-test') }] });
        assert.match(received[1], /application\/pdf/);
        assert.match(received[1], /report\.pdf/);
        assert.ok(received[1].includes(Buffer.from('%PDF-test').toString('base64')));
    } finally {
        await new Promise<void>(resolve => server.close(resolve));
    }
    await assert.rejects(send(message), /SMTP delivery failed/);
});

test('legacy Resend configuration handles API errors and network failures', async () => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
        const send = createEmailSender({ RESEND_API_KEY: 'disposable-test-key', RESEND_BASE_URL: baseUrl });
        let received;
        server.once('request', async (req, res) => {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk);
            received = JSON.parse(Buffer.concat(chunks).toString());
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'test-id' }));
        });
        const file = { filename: 'report.png', content: Buffer.from('png-test'), contentType: 'image/png' };
        await send({ ...message, attachments: [file] });
        assert.deepEqual(received, {
            ...message,
            from: 'Dory<noreply@getdory.dev>',
            attachments: [{ filename: file.filename, content_type: file.contentType, content: file.content.toString('base64') }],
        });
        server.once('request', (_req, res) => {
            res.writeHead(422, { 'Content-Type': 'application/json' }).end(JSON.stringify({ statusCode: 422, name: 'validation_error', message: 'Invalid sender' }));
        });
        await assert.rejects(send(message), { message: 'Resend delivery failed (HTTP 422)' });
        await new Promise<void>(resolve => server.close(() => resolve()));
        await assert.rejects(send(message), { message: 'Resend delivery failed' });
    } finally {
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }
});
