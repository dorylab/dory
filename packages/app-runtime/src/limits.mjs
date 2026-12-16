export const maxInput = 1024 * 1024;
export const maxBundle = 4 * maxInput;
export const maxContract = maxInput;
export const size = value => Buffer.byteLength(JSON.stringify(value) ?? '');
export function requireOk(ok, reason = 'FORBIDDEN') {
    if (!ok) throw Error(reason);
}
