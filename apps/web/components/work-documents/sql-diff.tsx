import { useMemo } from 'react';
import { diffLines } from 'diff';
import { ChangedLines } from './sql-revision';

export function SqlDiff({ before, after }: { before: string; after: string }) {
    const changes = useMemo(
        () =>
            diffLines(before, after, { timeout: 40 }) ?? [
                { removed: true, added: false, value: before },
                { added: true, removed: false, value: after },
            ],
        [before, after],
    );
    return <ChangedLines changes={changes} />;
}
