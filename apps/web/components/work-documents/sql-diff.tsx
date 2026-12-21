import { useMemo } from 'react';
import { diffLines } from 'diff';

export function SqlDiff({ before, after }: { before: string; after: string }) {
    const changes = useMemo(
        () =>
            diffLines(before, after, { timeout: 40 }) ?? [
                { removed: true, added: false, value: before },
                { added: true, removed: false, value: after },
            ],
        [before, after],
    );
    return (
        <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">
            {changes
                .filter(change => change.added || change.removed)
                .map((change, index) => (
                    <span key={index} className={change.added ? 'block text-primary' : 'block text-destructive'}>
                        {change.value
                            .replace(/\n$/, '')
                            .split('\n')
                            .map(line => (change.added ? '+ ' : '− ') + line)
                            .join('\n')}
                    </span>
                ))}
        </pre>
    );
}
