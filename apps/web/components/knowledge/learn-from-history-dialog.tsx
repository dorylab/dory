'use client';

import { useAiSettings } from '@/lib/client/ai-settings';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { MemoryPreview, MemoryLearningResult, MemoryUpdate } from '@dory/shared/types/knowledge-memory';
import { applyMemoryUpdates } from '@/lib/server/knowledge-memory/patch';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { SqlDiff } from '@/components/work-documents/sql-diff';
import type { MemoryClient } from './memory-client';

type Props = { client: MemoryClient; back: () => void; saved: () => Promise<void> };
const once = { gcTime: 0, retry: false, networkMode: 'always' } as const;

export function LearnFromHistory({ client, back, saved }: Props) {
    const t = useTranslations('Memory');
    const ai = useAiAvailability();
    const settings = useAiSettings();
    const router = useRouter();
    const { connectionId, options } = client;
    const [days, setDays] = useState('30');
    const [preview, setPreview] = useState<MemoryPreview>();
    const error = (reason: unknown) => {
        if (reason instanceof Error && reason.message === 'MEMORY_LEARNING_UNSUPPORTED_PROVIDER') {
            toast.error(t('provider'), { action: settings.canManage ? { label: t('settings'), onClick: () => router.push(settings.href) } : undefined });
            return;
        }
        if (!ai.handleError(reason, { toast: true })) toast.error(t('learningFailed'));
    };
    const samples = useMutation({
        ...once,
        mutationFn: async () => {
            if (!(await ai.confirm({ toast: true }))) return;
            return executeActionClient<MemoryPreview>('knowledge.previewMemoryLearning', { connectionId, days: Number(days) }, options);
        },
        onSuccess: setPreview,
        onError: error,
    });
    const generate = useMutation({
        ...once,
        mutationFn: (token: string) => executeActionClient<MemoryLearningResult>('knowledge.generateMemoryLearning', { connectionId, token }, options),
        onMutate: () => setPreview(undefined),
        onError: error,
    });
    if (generate.data) return <Review result={generate.data} client={client} back={back} saved={saved} />;
    const busy = samples.isPending || generate.isPending;
    return (
        <>
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={back}>
                    {t('back')}
                </Button>
                <h3 className="mr-auto font-medium">{t('learn')}</h3>
                <Select
                    value={days}
                    disabled={busy}
                    onValueChange={d => {
                        if (d === null) return;
                        setPreview(undefined);
                        setDays(d);
                    }}
                >
                    <SelectTrigger aria-label={t('range')}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {[7, 30, 90, 0].map(d => (
                            <SelectItem key={d} value={String(d)}>
                                {d ? t('days', { days: d }) : t('all')}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Button variant="outline" disabled={busy} onClick={() => samples.mutate()}>
                    {t('samples')}
                </Button>
            </div>
            <p className="text-muted-foreground text-sm">{t('consent')}</p>
            {busy && <p role="status">{t('loading')}</p>}
            {preview &&
                (preview.queries.length ? (
                    <>
                        <p className="text-sm">
                            {t('budget', { model: preview.model, count: preview.queries.length, total: preview.total, input: preview.inputTokens, output: preview.outputTokens })}
                        </p>
                        <div className="max-h-80 divide-y overflow-auto rounded-md border">
                            {preview.memory && (
                                <pre className="whitespace-pre-wrap break-words p-3 text-xs">
                                    Memory.md{'\n'}
                                    {preview.memory}
                                </pre>
                            )}
                            {preview.queries.map((row, i) => (
                                <div key={i} className="space-y-1 p-3 text-xs">
                                    <div className="text-muted-foreground">
                                        {row.database} × {row.occurrences}
                                    </div>
                                    <pre className="whitespace-pre-wrap break-words">{row.sql}</pre>
                                </div>
                            ))}
                        </div>
                        <Button disabled={busy} className="self-end" onClick={() => generate.mutate(preview.token)}>
                            {t('generate')}
                        </Button>
                    </>
                ) : (
                    <p role="status">{t('noSamples')}</p>
                ))}
        </>
    );
}

function Review({ client, back, saved, result }: Props & { result: MemoryLearningResult }) {
    const t = useTranslations('Memory');
    const [edits, setEdits] = useState(() => result.updates.map(update => ({ ...update, accepted: false })));
    const selected = edits.filter(e => e.accepted);
    function preview(updates: MemoryUpdate[]) {
        try {
            return applyMemoryUpdates(result.contentText, updates);
        } catch {
            return null;
        }
    }
    const after = preview(selected);
    const save = useMutation({
        ...once,
        mutationFn: () => client.save(after!, result.revision, 'learning'),
        onSuccess: saved,
        onError: () => {
            void client.refresh();
            toast.error(t('changed'));
        },
    });
    return (
        <>
            <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={save.isPending} onClick={back}>
                    {t('back')}
                </Button>
                <h3 className="font-medium">{t('review')}</h3>
            </div>
            {!edits.length && <p role="status">{t('noUpdates')}</p>}
            {edits.map((item, i) => {
                const update = (patch: Partial<typeof item>) => setEdits(items => items.map((old, index) => (index === i ? { ...old, ...patch } : old)));
                return (
                    <div key={i} className="space-y-2 rounded-md border p-3">
                        <label className="flex items-center gap-2 text-sm">
                            <Checkbox disabled={save.isPending} checked={item.accepted} onCheckedChange={checked => update({ accepted: checked === true })} />
                            {item.reason}
                        </label>
                        {item.oldText && <p className="whitespace-pre-wrap text-xs text-muted-foreground line-through">{item.oldText}</p>}
                        <Textarea disabled={save.isPending} aria-label={item.reason} value={item.newText} onChange={event => update({ newText: event.target.value })} />
                    </div>
                );
            })}
            {selected.length > 0 && (after === null ? <p role="alert">{t('changed')}</p> : <SqlDiff before={result.contentText} after={after} />)}
            {!!edits.length && (
                <Button className="self-end" disabled={!after || after === result.contentText || save.isPending} onClick={() => save.mutate()}>
                    {t('apply', { count: selected.length })}
                </Button>
            )}
        </>
    );
}
