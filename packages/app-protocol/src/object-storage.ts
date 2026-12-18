import { z } from 'zod';

// Endpoints are supplied only by the trusted administrator. Browser clients
// select an opaque handle and cannot override the destination or the prefix.
export const objectLocation = z.strictObject({
    bucket: z
        .string()
        .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
        .refine(v => !v.includes('..')),
    prefix: z
        .string()
        .max(1024)
        .refine(v => !v || v.split('/').every(p => /^[\w.-]+$/.test(p) && p !== '.' && p !== '..')),
    region: z.string().regex(/^[a-z0-9-]{1,64}$/),
    pathStyle: z.boolean(),
    endpoint: z
        .string()
        .max(512)
        .refine(s => {
            try {
                const url = new URL(s);
                return url.origin === s && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
            } catch {
                return false;
            }
        })
        .optional(),
});
export const storageCredentials = z.strictObject({
    accessKeyId: z.string().min(1).max(512),
    secretAccessKey: z.string().min(1).max(4096),
    sessionToken: z.string().min(1).max(8192).optional(),
});
export const objectStorage = objectLocation.extend(storageCredentials.shape);
export type ObjectLocation = z.infer<typeof objectLocation>;
const setting = z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\p{Cc}]+$/u);
export const remoteLocation = z.strictObject({
    endpoint: z
        .string()
        .min(1)
        .max(2048)
        .refine(value => {
            try {
                const url = new URL(value);
                return /^https?:\/\/[^\s/?#@\\]+\/?$/i.test(value) && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
            } catch {
                return false;
            }
        })
        .transform(value => new URL(value).origin),
    username: setting,
    database: setting.optional(),
    warehouse: setting.optional(),
    role: setting.optional(),
});
export const remoteCredentials = remoteLocation.extend({ password: z.string().max(8192) });
export const remoteDraft = remoteLocation.extend({ password: z.string().max(8192).optional() });
export type RemoteLocation = z.infer<typeof remoteLocation>;
export type RemoteCredentials = z.infer<typeof remoteCredentials>;
export type RemoteDraft = z.infer<typeof remoteDraft>;
export function remotePassword(draft: RemoteDraft, previous?: RemoteLocation, read?: () => string): RemoteCredentials {
    const { password, ...location } = remoteDraft.parse(draft);
    if (password !== undefined) return { ...location, password };
    if (!previous || !read || location.endpoint !== previous.endpoint || location.username !== previous.username) throw Error('CREDENTIALS_UNAVAILABLE');
    return { ...location, password: read() };
}
export type DriverConfig = {
    directory: string;
    storage?: z.infer<typeof objectStorage>;
    remote?: RemoteCredentials;
    /** Only available in a paired Desktop development session. Never supplied by the workspace. */
    development?: {
        sampleDirectory: string;
        mode: 'sample' | 'live';
        setMode: (mode: 'sample' | 'live') => void;
    };
};
export type StorageChoice = { handle: string; label: string; location: ObjectLocation; appId: string };
export const isStorageReference = (value: string) => /^store:[a-f0-9]{64}$/.test(value);
