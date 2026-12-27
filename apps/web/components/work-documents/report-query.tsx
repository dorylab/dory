'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { format } from 'sql-formatter';
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { Button } from '@/registry/new-york-v4/ui/button';

// Only format dense single-line previews. Copying, editing and execution always
// use the unmodified evidence, even when a dialect cannot be formatted.
function readableQuery(sql: string) {
    if (sql.length < 84 || sql.length > 12000 || sql.trim().includes('\n')) return sql;
    try {
        return format(sql, { keywordCase: 'upper', expressionWidth: 88, tabWidth: 2 });
    } catch {
        return sql;
    }
}

export function ReportQuery({ sql, label }: { sql: string; label?: string }) {
    const t = useTranslations('WorkDocuments.Evidence');
    const captions = useTranslations('ReportData');
    const [original, setOriginal] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const formatted = useMemo(() => readableQuery(sql), [sql]);
    const display = original ? sql : formatted;
    const collapsible = display.split('\n').length > (formatted !== sql ? 12 : 5) || display.length > 430;
    const toggle = t(expanded ? 'CollapseSql' : 'ExpandSql');
    return (
        <SmartCodeBlock
            label={label ?? t('SourceQuery')}
            value={display}
            copyValue={sql}
            copyLabel={t('CopySql')}
            type="sql"
            toolbar
            className={!collapsible || expanded ? undefined : '[&_pre]:max-h-[6.1rem] [&_pre]:overflow-auto!'}
            maxHeightClassName="max-h-[44dvh]"
            actions={
                <>
                    {formatted !== sql && (
                        <Button
                            type="button"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            variant="ghost"
                            onClick={() => {
                                setOriginal(!original);
                                setExpanded(false);
                            }}
                        >
                            {captions(original ? 'format' : 'original')}
                        </Button>
                    )}
                    {collapsible && (
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={toggle} title={toggle} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                            {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
                        </Button>
                    )}
                </>
            }
        />
    );
}
