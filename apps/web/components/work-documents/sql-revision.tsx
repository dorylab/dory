'use client';

import { memo, useMemo } from 'react';
import { diffLines } from 'diff';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/registry/new-york-v4/ui/collapsible';

// The copy action always uses the original statement, including whitespace and its final newline.
function lines(value: string) {
    return value.replace(/\r?\n$/, '').split(/\r?\n/);
}

function Statement({ label, sql, changes, side }: { label: string; sql: string; changes: ReturnType<typeof diffLines> | undefined; side: 'before' | 'after' }) {
    const t = useTranslations('SqlHandoff');
    const variants = changes?.flatMap(change => {
        if (side === 'before' ? change.added : change.removed) return [];
        return lines(change.value).map(() => (change.added || change.removed ? ('highlighted' as const) : ('default' as const)));
    });
    return (
        <SmartCodeBlock label={label} contentLabel={label} type="sql" value={sql} toolbar copyLabel={t('Copy', { label })} lineVariants={variants} maxHeightClassName="max-h-64" />
    );
}

export function ChangedLines({ changes, label }: { changes: Array<{ value: string; added: boolean; removed: boolean }>; label?: string }) {
    const changed = changes.flatMap(chunk =>
        chunk.removed || chunk.added ? lines(chunk.value).map(value => ({ value, variant: chunk.removed ? ('removed' as const) : ('added' as const) })) : [],
    );
    if (!changed.length) return null;
    return (
        <SmartCodeBlock
            contentLabel={label}
            type="sql"
            value={changed.map(line => line.value).join('\n') + '\n'}
            lineVariants={changed.map(line => line.variant)}
            copyValue={changed.map(line => (line.variant === 'added' ? '+ ' : '− ') + line.value).join('\n')}
        />
    );
}

export const SqlRevision = memo(function SqlRevision({ before, after }: { before: string; after: string }) {
    const t = useTranslations('SqlHandoff');
    const changes = useMemo(() => diffLines(before, after, { timeout: 40 }), [before, after]);
    if (before === after) return null;
    return (
        <Collapsible className="min-w-0 space-y-2 text-xs" defaultOpen={!changes}>
            {changes ? (
                <ChangedLines changes={changes} label={t('ChangedLines')} />
            ) : (
                <p role="status" className="text-muted-foreground">
                    {t('DiffTimedOut')}
                </p>
            )}
            <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 rounded font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronDown className="size-3.5 -rotate-90 group-data-[state=open]:rotate-0" />
                {t('Both')}
            </CollapsibleTrigger>
            <CollapsibleContent className="min-w-0 space-y-2">
                <Statement label={t('Before')} sql={before} changes={changes} side="before" />
                <Statement label={t('After')} sql={after} changes={changes} side="after" />
            </CollapsibleContent>
        </Collapsible>
    );
});
