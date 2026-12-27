import { logger } from 'better-auth';
import { createTransport } from 'nodemailer';
import { Resend } from 'resend';

type EmailMessage = {
    to: string;
    subject: string;
    text: string;
    html?: string;
    attachments?: { filename: string; content: Buffer; contentType: string }[];
};

type EmailEnvironment = Readonly<Record<string, string | undefined>>;
type DeliverEmail = (message: EmailMessage) => Promise<void>;

function createSmtpDelivery(env: EmailEnvironment): DeliverEmail {
    const host = env.SMTP_HOST?.trim();
    const from = env.EMAIL_FROM?.trim();
    if (!host || !from) throw new Error('SMTP requires SMTP_HOST and EMAIL_FROM');

    const security = env.SMTP_SECURITY?.trim() || 'starttls';
    if (security !== 'starttls' && security !== 'tls' && security !== 'none') {
        throw new Error('SMTP_SECURITY must be starttls, tls, or none');
    }
    const defaultPorts = { starttls: '587', tls: '465', none: '25' };
    const portSetting = env.SMTP_PORT?.trim() || defaultPorts[security];
    const port = Number(portSetting);
    if (!/^\d+$/.test(portSetting) || port < 1 || port > 65535) throw new Error('Invalid SMTP_PORT');

    const user = env.SMTP_USER?.trim();
    const pass = env.SMTP_PASS;
    if (Boolean(user) !== Boolean(pass)) throw new Error('SMTP_USER and SMTP_PASS must be set together');

    const smtp = createTransport({
        host,
        port,
        secure: security === 'tls',
        requireTLS: security === 'starttls',
        ignoreTLS: security === 'none',
        auth: user && pass ? { user, pass } : undefined,
    });
    return async message => {
        try {
            const result = await smtp.sendMail({ ...message, from });
            if (result.accepted.length && !result.rejected.length) return;
        } catch (error) {
            // SMTP replies may echo credentials or message content. Only report standard transport codes.
            const code = error instanceof Error && 'code' in error ? error.code : undefined;
            const knownCodes = ['EAUTH', 'EENVELOPE', 'ETLS', 'ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'EDNS', 'EMESSAGE'];
            throw new Error(typeof code === 'string' && knownCodes.includes(code) ? `SMTP delivery failed (${code})` : 'SMTP delivery failed');
        }
        throw new Error('SMTP recipient rejected');
    };
}

function createResendDelivery(env: EmailEnvironment): DeliverEmail {
    const key = env.RESEND_API_KEY?.trim();
    if (!key) throw new Error('Resend requires RESEND_API_KEY');
    // Reject malformed header values before the HTTP client can include them in an error.
    if (!/^[!-~]+$/.test(key)) throw new Error('Invalid RESEND_API_KEY');
    const resend = new Resend(key, { baseUrl: env.RESEND_BASE_URL });
    const from = env.EMAIL_FROM?.trim() || 'Dory<noreply@getdory.dev>';
    return async message => {
        const { data, error } = await resend.emails
            .send({ ...message, from, attachments: message.attachments?.map(file => ({ ...file, content: file.content.toString('base64') })) })
            .catch(() => {
                throw new Error('Resend delivery failed');
            });
        if (error || !data?.id) {
            const status = error?.statusCode;
            throw new Error(typeof status === 'number' ? `Resend delivery failed (HTTP ${status})` : 'Resend delivery failed');
        }
    };
}

export function createEmailSender(env: EmailEnvironment) {
    let deliver: DeliverEmail | undefined;
    const provider = env.EMAIL_PROVIDER?.trim() || 'resend';
    return async (message: EmailMessage) => {
        try {
            if (provider !== 'smtp' && provider !== 'resend') throw new Error('EMAIL_PROVIDER must be smtp or resend');
            deliver ??= provider === 'smtp' ? createSmtpDelivery(env) : createResendDelivery(env);
            await deliver(message);
            logger.info(`[email] ${provider} accepted message`);
        } catch (error) {
            // Configuration and delivery errors contain only setting names or sanitized transport status.
            logger.error('[email] ' + (error instanceof Error ? error.message : 'Delivery failed'));
            throw error;
        }
    };
}

export const sendEmail = createEmailSender(process.env);
