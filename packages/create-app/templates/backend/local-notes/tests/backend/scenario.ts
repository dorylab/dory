export const method = 'searchNotes';
export const input = { keyword: 'review', category: 'favorites' };
const note = { id: 1, title: 'Review', owner: 'Sam', pinned: false };
export const expected = { notes: [note], pinned: 0, favorites: [1], total: 1 };
export async function operation(name: string) {
    if (name === 'data.scan') return { rows: [note], hasMore: false };
    if (name === 'kv.get') return [1];
    if (name === 'driver.invoke') return 0;
    throw Error('Unexpected operation ' + name);
}
