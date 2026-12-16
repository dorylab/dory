export const method = 'tables';
export const input = {};
export const expected = ['notes', 'pinned'];
export async function operation(name: string) {
    if (name === 'catalog.listTables') return ['pinned', 'notes'];
    throw Error('Unexpected operation ' + name);
}
