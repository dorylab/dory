'use client';

import { memo, useMemo } from 'react';
import { diffLines } from 'diff';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { CodeBlock, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine } from '@/registry/new-york-v4/ui/code-block';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/registry/new-york-v4/ui/collapsible';

// The copy action always uses the original statement, including whitespace and its final newline.
function lines(value: string) {
    return value.replace(/\r?\n$/, '').split(/\r?\n/);
}

function Statement({ label, sql, changes, side }: { label: string; sql: string; changes: ReturnType<typeof diffLines> | undefined; side: 'before' | 'after' }) {
    const t = useTranslations('SqlHandoff');
    return (
        <CodeBlock>
            <CodeBlockHeader>
                <span className="font-medium">{label}</span>
                <CodeBlockCopyButton value={sql} label={t('Copy', { label })} copied={t('Copied')} failed={t('CopyFailed')} />
            </CodeBlockHeader>
            <CodeBlockContent wrap aria-label={label} className="max-h-64">
                {changes ? (
                    changes.map((change, index) => {
                        if (side === 'before' ? change.added : change.removed) return null;
                        const variant = change.added || change.removed ? 'highlighted' : 'default';
                        return lines(change.value).map((line, i) => (
                            <CodeBlockLine key={index + '-' + i} variant={variant}>
                                {line}
                            </CodeBlockLine>
                        ));
                    })
                ) : (
                    <span className="px-3">{sql}</span>
                )}
            </CodeBlockContent>
        </CodeBlock>
    );
}

export const SqlRevision = memo(function SqlRevision({ before, after }: { before: string; after: string }) {
    const t = useTranslations('SqlHandoff');
    const changes = useMemo(() => diffLines(before, after, { timeout: 40 }), [before, after]);
    if (before === after) return null;
    return (
        <Collapsible className="min-w-0 space-y-2 text-xs" defaultOpen={!changes}>
            {changes ? (
                <CodeBlock>
                    <CodeBlockContent wrap className="max-h-80 text-foreground" aria-label={t('ChangedLines')}>
                        {changes.map(
                            (change, index) =>
                                (change.removed || change.added) &&
                                lines(change.value).map((line, i) => (
                                    <CodeBlockLine key={index + '-' + i} variant={change.removed ? 'removed' : 'added'}>
                                        {line}
                                    </CodeBlockLine>
                                )),
                        )}
                    </CodeBlockContent>
                </CodeBlock>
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
