export const method = 'greet';
export const input = { greeting: 'Hello' };
export const expected = 'Hello · Sample';
export async function operation(name: string) {
    throw Error('Unexpected operation ' + name);
}
