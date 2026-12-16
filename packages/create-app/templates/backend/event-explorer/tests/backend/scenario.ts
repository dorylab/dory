export const method = 'countEvents';
export const input = { viewId: 'c5d58c20-4823-44f0-b91e-c2d58dff23ec', from: 0, to: 48_000 };
export const expected = [2, ...Array<number>(46).fill(0), 1];
export async function operation(name: string) {
    if (name === 'views.list') return [{ id: input.viewId, config: {} }];
    if (name === 'data.aggregate')
        return {
            buckets: [
                { time: 0, count: 2 },
                { time: 47_000, count: 1 },
            ],
        };
    throw Error('Unexpected operation ' + name);
}
