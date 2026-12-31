'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton } from '@/registry/new-york-v4/ui/code-block';
import type { highlightSql } from './trace-sql-highlight';

type Highlight = { sql: string; spans: Awaited<ReturnType<typeof highlightSql>> };

export function TraceSql({ sql }: { sql: string }) {
    const t = useTranslations('SqlHandoff');
    const [highlight, setHighlight] = useState<Highlight>();
    useEffect(() => {
        // Keep large imports readable and copyable without blocking the main thread.
        if (sql.length > 100_000) return;
        let active = true;
        void import('./trace-sql-highlight')
            .then(async ({ highlightSql }) => {
                if (!active) return;
                const spans = await highlightSql(sql);
                if (active) setHighlight({ sql, spans });
            })
            .catch(() => {
                // The unmodified statement is already visible if highlighting is unavailable.
            });
        return () => {
            active = false;
        };
    }, [sql]);

    return (
        <CodeBlock size="sm" className="border-0 bg-muted/50 text-foreground" data-testid="trace-sql">
            <CodeBlockActions>
                <CodeBlockCopyButton value={sql} label={t('Copy', { label: 'SQL' })} copied={t('Copied')} failed={t('CopyFailed')} />
            </CodeBlockActions>
            <CodeBlockContent wrap className="max-h-56">
                <span className="block ps-3 pe-10">
                    {highlight?.sql === sql
                        ? highlight.spans.map(span => (
                              <span key={span.offset} className="dark:text-(--shiki-dark)!" style={span.style as CSSProperties}>
                                  {span.content}
                              </span>
                          ))
                        : sql}
                </span>
            </CodeBlockContent>
        </CodeBlock>
    );
}
