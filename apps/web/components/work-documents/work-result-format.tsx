'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { PaintBucket } from 'lucide-react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectTrigger, SelectContent, SelectValue, SelectItem } from '@/registry/new-york-v4/ui/select';
import { isHighlighted, validRule, type ResultRule } from '@/lib/chat-context/result-format';

export function useWorkResultFormat(key: string | undefined, columns: { name: string; type: string | null }[]) {
    const t = useTranslations('WorkConversationActions');
    const enabled = useWorkReportStage('P2');
    const [saved, setSaved] = useState<{ key: string; rule: unknown }>();
    const [editing, setEditing] = useState(false);
    const [field, setField] = useState('');
    const [operator, setOperator] = useState('>');
    const [threshold, setThreshold] = useState('');
    const [failed, setFailed] = useState(false);
    const storage = enabled && key ? 'dory:result-format:' + key : null;
    useEffect(() => {
        if (!storage) return;
        setEditing(false);
        try {
            setSaved({ key: storage, rule: JSON.parse(localStorage.getItem(storage) ?? 'null') });
        } catch {
            setSaved(undefined);
        }
    }, [storage]);
    const rule = saved?.key === storage ? validRule(saved?.rule, columns) : null;
    const change = (next: ResultRule | null) => {
        if (!storage) return;
        setSaved({ key: storage, rule: next });
        setEditing(false);
        try {
            if (next) localStorage.setItem(storage, JSON.stringify(next));
            else localStorage.removeItem(storage);
            setFailed(false);
        } catch {
            setFailed(true);
        }
    };
    const next = threshold.trim() ? validRule({ field, type: columns.find(col => col.name === field)?.type ?? null, operator, threshold: Number(threshold) }, columns) : null;
    return {
        highlighted: (column: string, value: unknown) => Boolean(rule && column === rule.field && isHighlighted(value, rule)),
        controls: storage && columns.length > 0 && (
            <>
                <Button
                    type="button"
                    size="sm"
                    variant={rule ? 'secondary' : 'ghost'}
                    aria-label={t('Format')}
                    aria-expanded={editing}
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                        setField(rule?.field ?? columns[0].name);
                        setOperator(rule?.operator ?? '>');
                        setThreshold(String(rule?.threshold ?? ''));
                        setEditing(!editing);
                    }}
                >
                    <PaintBucket className="size-3.5" />
                    {rule ? rule.field + ' ' + rule.operator + ' ' + rule.threshold : t('Format')}
                </Button>
                {failed && (
                    <span role="status" className="text-xs text-destructive">
                        {t('FormatVolatile')}
                    </span>
                )}
                {editing && (
                    <div className="flex w-full min-w-0 flex-wrap items-center gap-1 text-xs">
                        <Select value={field} onValueChange={value => value !== null && setField(value)}>
                            <SelectTrigger size="sm" aria-label={t('FormatField')} className="max-w-40">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {columns
                                    .filter(c => c.name && columns.filter(item => item.name === c.name).length === 1)
                                    .map(c => (
                                        <SelectItem key={c.name} value={c.name}>
                                            {c.name}
                                        </SelectItem>
                                    ))}
                            </SelectContent>
                        </Select>
                        <Select value={operator} onValueChange={value => value !== null && setOperator(value)}>
                            <SelectTrigger size="sm" aria-label={t('FormatOperator')}>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {['>', '>=', '=', '<=', '<'].map(op => (
                                    <SelectItem key={op} value={op}>
                                        {op}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Input type="number" step="any" className="h-8 w-24" aria-label={t('Threshold')} value={threshold} onChange={e => setThreshold(e.target.value)} />
                        <Button type="button" size="sm" variant="outline" disabled={!next} onClick={() => change(next)}>
                            {t('Highlight')}
                        </Button>
                        {rule && (
                            <Button type="button" size="sm" variant="ghost" onClick={() => change(null)}>
                                {t('ClearFormat')}
                            </Button>
                        )}
                    </div>
                )}
            </>
        ),
    };
}
