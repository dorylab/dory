'use client';

import { useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { FileUp, FolderOpen, Loader2 } from 'lucide-react';
import type { CandidatePreview, ConnectionImportBridge, ImportDecision, ImportResult, ImportSession, ImportSource, SourceSummary } from '@dory/shared/types/connection-import';
import type { ConnectionListItem } from '@dory/shared/types/connections';
import { cn } from '@dory/web-utils';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { Candidate } from './candidate';
import { names, review, type Choices, type Choice } from './preview';

interface Props {
    bridge: ConnectionImportBridge;
    project?: ImportSession;
    existing: ConnectionListItem[];
    onClose: () => void;
    onEdit: (item: ConnectionListItem) => void;
}

export function ConnectionImportDialog({ bridge, project, existing, onClose, onEdit }: Props) {
    const t = useTranslations('Connections.Import');
    const client = useQueryClient();
    const fields = useRef<HTMLFieldSetElement>(null);
    const [step, setStep] = useState<'sources' | 'review' | 'result'>('sources');
    const [chosen, setChosen] = useState<ImportSource[]>(() => project?.sources.filter(s => s.count > 0).map(s => s.source) ?? []);
    const [updates, setUpdates] = useState<Partial<Record<ImportSource, SourceSummary>>>({});
    const [include, setInclude] = useState(true);
    const [items, setItems] = useState<CandidatePreview[]>([]);
    const [choices, setChoices] = useState<Choices>({});
    const [results, setResults] = useState<ImportResult[]>([]);
    const [snapshot, setSnapshot] = useState(existing);
    const [instance] = useState(() => crypto.randomUUID());
    const discovery = useQuery({
        queryKey: ['import-connections', instance],
        queryFn: () => project ?? bridge.discover(),
        retry: false,
        gcTime: 0,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    const session = discovery.data;
    const action = useMutation({ mutationFn: async (task: () => Promise<void>) => task(), gcTime: 0, retry: false });
    const busy = action.isPending;
    const rows = useMemo(() => review(items, choices, snapshot), [items, choices, snapshot]);
    const selected = rows.filter(row => row.selected);
    const retryIds = new Set(results.filter(entry => entry.issue === 'failed').map(entry => entry.id));
    const sources = session?.sources.map(s => updates[s.source] ?? s) ?? [];
    const close = () => {
        if (session) void bridge.cancel(session.id).catch(() => {});
        onClose();
    };
    const select = (source: ImportSource, checked: boolean) => setChosen(prev => (checked ? [...new Set([...prev, source])] : prev.filter(s => s !== source)));
    function update(id: string, change: Choice) {
        setChoices(prev => ({ ...prev, [id]: { ...prev[id], ...change, edits: { ...prev[id]?.edits, ...change.edits } } }));
    }
    function browse(source: ImportSource, file = false) {
        if (!session) return;
        action.mutate(async () => {
            const summary = await bridge.chooseLocation(session.id, source, file);
            if (summary) {
                setUpdates(prev => ({ ...prev, [source]: summary }));
                select(source, summary.count > 0);
            }
        });
    }
    function preview() {
        if (!session) return;
        action.mutate(async () => {
            const candidates = await bridge.preview(session.id, chosen);
            setSnapshot(existing);
            setItems(candidates);
            setStep('review');
        });
    }
    function save(decisions: ImportDecision[]) {
        if (!session || !decisions.length) return;
        action.mutate(async () => {
            // Keep credentials in uncontrolled inputs only. Never attach them to mutation variables or results.
            const read = (id: string, key: string) => {
                const input = fields.current?.elements.namedItem(id + '-' + key);
                return input instanceof HTMLInputElement ? input.value || undefined : undefined;
            };
            const response = await bridge.commit(
                session.id,
                decisions.map(d =>
                    include
                        ? {
                              ...d,
                              credentials: {
                                  password: read(d.id, 'password'),
                                  sshPassword: read(d.id, 'sshPassword'),
                                  passphrase: read(d.id, 'passphrase'),
                                  tlsPassphrase: read(d.id, 'tlsPassphrase'),
                              },
                          }
                        : d,
                ),
                include,
            );
            const byId = new Map([...results, ...response].map(result => [result.id, result]));
            setResults(
                rows.map(
                    row =>
                        byId.get(row.item.id) ?? { id: row.item.id, status: 'skipped', issue: row.reason ?? (row.duplicate ? 'duplicate' : row.conflict ? 'conflict' : 'skipped') },
                ),
            );
            setStep('result');
            await client.invalidateQueries({ queryKey: ['connections'] });
        });
    }
    const descriptions = {
        review: t('reviewHint'),
        result: t('summary', {
            created: results.filter(r => r.status === 'created').length,
            skipped: results.filter(r => r.status === 'skipped').length,
            failed: results.filter(r => r.status === 'failed').length,
        }),
    };
    return (
        <Dialog
            disablePointerDismissal
            open
            onOpenChange={open => {
                if (!open) close();
            }}
        >
            <DialogContent
                className={cn(
                    'flex max-h-[min(90dvh,52rem)] w-[calc(100%-2rem)] flex-col gap-3 overflow-y-auto p-4 text-card-foreground sm:p-6',
                    step === 'sources' ? 'sm:max-w-2xl' : 'sm:max-w-3xl',
                )}
            >
                <DialogHeader className="shrink-0 pr-6 text-left">
                    <DialogTitle>{t(project && step === 'sources' ? 'project' : step)}</DialogTitle>
                    {project && step === 'sources' && <DialogDescription>{t('projectHint')}</DialogDescription>}
                    {step !== 'sources' && <DialogDescription>{descriptions[step]}</DialogDescription>}
                </DialogHeader>
                {discovery.isPending && <Loader2 aria-label={t('loading')} className="mx-auto animate-spin" />}
                {(discovery.isError || action.isError) && (
                    <p role="alert" className="text-sm text-destructive">
                        {t('error')}
                    </p>
                )}
                {/* Chromium can paint a flex-shrunk fieldset's contents outside its scroll bounds. */}
                <div hidden={!session} className="min-h-24 overflow-y-auto overscroll-contain rounded-lg border">
                    <fieldset ref={fields} disabled={busy} className="min-w-0 divide-y text-sm">
                        {step === 'sources' && session && (
                            <div className="divide-y">
                                {sources.map(({ source, state, count }) => (
                                    <div className="flex flex-wrap items-center gap-2 px-3 py-3" key={source}>
                                        <label className="flex flex-1 cursor-pointer items-center gap-2">
                                            <Checkbox checked={chosen.includes(source)} onCheckedChange={v => select(source, v === true)} disabled={!count} />
                                            <Image
                                                src={`/images/logos/connection-import/${source}.png`}
                                                alt=""
                                                width={32}
                                                height={32}
                                                unoptimized
                                                className={cn(
                                                    'size-8 shrink-0',
                                                    // DataGrip fills its canvas, while DBeaver's white border blends into light backgrounds.
                                                    source === 'datagrip' && 'p-[3px]',
                                                    source === 'dbeaver' && 'scale-125 dark:scale-100',
                                                )}
                                            />
                                            <span>
                                                <span className="block font-medium">{names[source]}</span>
                                                <span className="text-xs text-muted-foreground">{t(state, { count })}</span>
                                            </span>
                                        </label>
                                        {(source === 'datagrip' || source === 'dbeaver') && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                aria-label={names[source] + (source === 'datagrip' ? ' dataSources.xml' : ' data-sources.json')}
                                                title={source === 'datagrip' ? 'dataSources.xml' : 'data-sources*.json'}
                                                onClick={() => browse(source, true)}
                                            >
                                                <FileUp className="size-4" /> {source === 'datagrip' ? 'XML' : 'JSON'}
                                            </Button>
                                        )}
                                        <Button variant="ghost" size="sm" aria-label={names[source] + ' ' + t('browse')} onClick={() => browse(source)}>
                                            <FolderOpen className="size-4" />
                                            {t('browse')}
                                        </Button>
                                    </div>
                                ))}
                            </div>
                        )}
                        {/* Keep only failed inputs mounted for a retry, without copying passwords into React state. */}
                        {step !== 'sources' &&
                            session &&
                            chosen.map(source => {
                                const group = rows.filter(row => row.item.source === source && (step === 'review' || retryIds.has(row.item.id)));
                                if (!group.length) return null;
                                const eligible = group.filter(row => !row.reason && !row.duplicate && !row.conflict);
                                const savedCount = group.filter(row => row.item.dbeaverAuth === 'saveEnabled').length;
                                const all = eligible.length > 0 && eligible.every(row => row.selected);
                                return (
                                    <section key={source} hidden={step === 'result'}>
                                        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 px-3 py-2">
                                            <h3 className="font-medium">
                                                {names[source]} · {group.filter(row => row.selected).length}/{group.length}
                                            </h3>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                disabled={!eligible.length}
                                                onClick={() =>
                                                    setChoices(prev => {
                                                        const next = { ...prev };
                                                        for (const { item } of eligible) next[item.id] = { ...prev[item.id], checked: !all };
                                                        return next;
                                                    })
                                                }
                                            >
                                                {t(all ? 'clear' : 'all')}
                                            </Button>
                                        </div>
                                        {savedCount > 0 && <p className="border-b px-3 py-2 text-xs text-muted-foreground">{t('dbeaverSaved', { count: savedCount })}</p>}
                                        <div className="divide-y">
                                            {group.map(row => (
                                                <Candidate
                                                    key={row.item.id}
                                                    row={row}
                                                    include={include}
                                                    change={change => update(row.item.id, change)}
                                                    selectFile={field =>
                                                        action.mutate(async () => {
                                                            const next = await bridge.chooseFile(session.id, row.item.id, field);
                                                            if (next) setItems(prev => prev.map(item => (item.id === next.id ? next : item)));
                                                        })
                                                    }
                                                />
                                            ))}
                                        </div>
                                    </section>
                                );
                            })}
                        {step === 'result' && (
                            <div className="divide-y">
                                {results.map((result, index) => {
                                    const row = rows[index];
                                    const saved = existing.find(item => item.connection.id === result.connectionId);
                                    return (
                                        <div key={result.id} className="flex items-center justify-between gap-3 p-3">
                                            <div className="min-w-0">
                                                <p className="break-all font-medium">{row.name}</p>
                                                <p className="text-xs text-muted-foreground">
                                                    {names[row.item.source]} · {t(result.issue ?? result.status)}
                                                </p>
                                            </div>
                                            {saved && result.issue === 'missingPassword' && (
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    onClick={() => {
                                                        close();
                                                        onEdit(saved);
                                                    }}
                                                >
                                                    {t('supply')}
                                                </Button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </fieldset>
                </div>
                {step !== 'result' && session && (
                    <label className="flex shrink-0 cursor-pointer items-start gap-2 text-sm">
                        <Checkbox className="mt-0.5" checked={include} disabled={busy} onCheckedChange={v => setInclude(v === true)} />
                        <span>
                            {t('passwords')}
                            <span className="block text-xs text-muted-foreground">{t('passwordHint')}</span>
                        </span>
                    </label>
                )}
                <DialogFooter className="shrink-0 flex-row flex-wrap justify-end">
                    {busy && <Loader2 className="my-auto size-4 animate-spin" aria-label={t('loading')} />}
                    <Button variant="outline" onClick={close}>
                        {t(step === 'result' ? 'done' : 'cancel')}
                    </Button>
                    {step === 'sources' &&
                        (discovery.isError ? (
                            <Button onClick={() => void discovery.refetch()}>{t('retry')}</Button>
                        ) : (
                            <Button disabled={busy || !chosen.length} onClick={preview}>
                                {t('continue')}
                            </Button>
                        ))}
                    {step === 'review' && (
                        <>
                            <Button variant="outline" disabled={busy} onClick={() => setStep('sources')}>
                                {t('back')}
                            </Button>
                            <Button disabled={busy || !selected.length} onClick={() => save(selected.map(r => r.decision))}>
                                {t('commit', { count: selected.length })}
                            </Button>
                        </>
                    )}
                    {step === 'result' && retryIds.size > 0 && (
                        <Button disabled={busy} onClick={() => save(rows.filter(r => retryIds.has(r.item.id)).map(r => r.decision))}>
                            {t('retry')}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
