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
export type DriverConfig = {
    directory: string;
    storage?: z.infer<typeof objectStorage>;
    /** Only available in a paired Desktop development session. Never supplied by the workspace. */
    development?: {
        sampleDirectory: string;
        mode: 'sample' | 'live';
        setMode: (mode: 'sample' | 'live') => void;
    };
};
export type StorageChoice = { handle: string; label: string; location: ObjectLocation; appId: string };
export const isStorageReference = (value: string) => /^store:[a-f0-9]{64}$/.test(value);
