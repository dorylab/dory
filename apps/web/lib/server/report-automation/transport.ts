import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { DeliveryPlan, DeliveryPreview, ReportChannel } from '@dory/shared/types/report-automation';
import { decrypt } from '@dory/shared/utils/crypto';
import ipaddr from 'ipaddr.js';

import { sendEmail } from '@/lib/email';

const hosts = {
    slack: ['hooks.slack.com', '/services/'],
    feishu: ['open.feishu.cn', '/open-apis/bot/v2/hook/'],
    dingtalk: ['oapi.dingtalk.com', '/robot/send'],
    wecom: ['qyapi.weixin.qq.com', '/cgi-bin/webhook/send'],
};
export function invalidTarget(): never {
    throw new DatabaseError('Check the channel, recipient, allowed content and HTTPS delivery settings.', 400);
}
export function webhook(channel: ReportChannel, value: string) {
    const url = URL.parse(value);
    if (
        !url ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.hash ||
        url.port ||
        !url.hostname.includes('.') ||
        isIP(url.hostname) ||
        url.hostname.endsWith('.local')
    )
        invalidTarget();
    if (channel !== 'webhook') {
        if (channel === 'email' || channel === 'inbox') invalidTarget();
        const [host, prefix] = hosts[channel];
        if (url.hostname !== host || !url.pathname.startsWith(prefix)) invalidTarget();
    }
    return url;
}
export async function resolveTarget(url: URL, resolver: (hostname: string, options: { family: 4; all: true }) => Promise<{ address: string; family: number }[]> = lookup) {
    const entries = await resolver(url.hostname, { family: 4, all: true });
    if (!entries.length || entries.some(r => r.family !== 4 || ipaddr.parse(r.address).range() !== 'unicast')) invalidTarget();
    return entries[0].address;
}
export function channelBody(channel: ReportChannel, preview: DeliveryPreview, id: string, revision: number, capturedAt?: Date, card = false) {
    const { text, files } = preview;
    if (card && (channel === 'feishu' || channel === 'wecom')) {
        const lines = text.split('\n');
        const url = lines.pop();
        if (!url?.startsWith('https://')) invalidTarget();
        const title = lines.shift() || 'Dory';
        const description = lines.join('\n');
        if (channel === 'wecom') return { msgtype: 'news', news: { articles: [{ title, description, url }] } };
        return {
            msg_type: 'interactive',
            card: {
                header: { title: { tag: 'plain_text', content: title } },
                elements: [
                    ...(description ? [{ tag: 'div', text: { tag: 'plain_text', content: description } }] : []),
                    { tag: 'action', actions: [{ tag: 'button', type: 'primary', text: { tag: 'plain_text', content: 'Dory' }, url }] },
                ],
            },
        };
    }
    switch (channel) {
        case 'slack':
            return { text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'), unfurl_links: false, unfurl_media: false, mrkdwn: false };
        case 'feishu':
            return { msg_type: 'text', content: { text } };
        case 'wecom':
        case 'dingtalk':
            return { msgtype: 'text', text: { content: text } };
        case 'webhook':
            return { event: 'report.published', version: 1, id, revision, refreshedAt: capturedAt?.toISOString(), text, attachments: files };
        default:
            invalidTarget();
    }
}
export type Receipt = 'accepted' | 'failed' | 'unknown';
export function receipt(channel: ReportChannel, status: number, body: string): Receipt {
    if (status < 200 || status >= 300) return status >= 500 || status === 408 ? 'unknown' : 'failed';
    if (channel === 'webhook') return 'accepted';
    if (channel === 'slack') return body.trim() === 'ok' ? 'accepted' : 'unknown';
    try {
        const json: unknown = JSON.parse(body);
        if (!json || typeof json !== 'object') return 'unknown';
        const code = channel === 'feishu' ? ('code' in json ? json.code : 'StatusCode' in json ? json.StatusCode : null) : 'errcode' in json ? json.errcode : null;
        return typeof code !== 'number' ? 'unknown' : code === 0 ? 'accepted' : 'failed';
    } catch {
        return 'unknown';
    }
}

export type Packet = { plan: DeliveryPlan; preview: DeliveryPreview; id: string; revision: number; capturedAt?: Date; signal: AbortSignal };
export async function prepareTransport({ plan, preview, id, revision, capturedAt, signal }: Packet): Promise<() => Promise<Receipt>> {
    const channel = plan.channel;
    if (channel === 'inbox') return async () => 'accepted';
    if (channel === 'email') {
        const to = plan.recipientEmail;
        if (!to) invalidTarget();
        const html = '<div style="white-space:pre-wrap">' + preview.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</div>';
        const attachments = preview.files.map(({ filename, contentType, base64 }) => ({ filename, contentType, content: Buffer.from(base64, 'base64') }));
        return async () => {
            await sendEmail({ to, subject: 'Dory · ' + preview.text.split('\n')[0].slice(0, 100), text: preview.text, html, attachments });
            return 'accepted';
        };
    }
    if (!plan.sealedUrl) invalidTarget();
    const url = webhook(channel, await decrypt(plan.sealedUrl));
    const address = await resolveTarget(url);
    const body = JSON.stringify(channelBody(channel, preview, id, revision, capturedAt, plan.card));
    // Pin the verified address and keep the original TLS hostname. No redirects or retries.
    return () =>
        new Promise<Receipt>((resolve, reject) => {
            const req = request(
                url,
                {
                    method: 'POST',
                    family: 4,
                    agent: false,
                    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
                    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Idempotency-Key': id },
                    lookup: (_name, _options, callback) => callback(null, address, 4),
                },
                res => {
                    let response = '';
                    res.setEncoding('utf8');
                    res.on('data', (chunk: string) => {
                        response += chunk;
                        if (response.length > 16384) res.destroy(new Error('Response too large.'));
                    });
                    res.on('error', reject);
                    res.on('end', () => resolve(receipt(channel, res.statusCode ?? 0, response)));
                },
            );
            req.on('error', reject);
            req.end(body);
        });
}
