'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Database, EllipsisVertical, Layers, ListFilter, Plus, Tag } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { sourceEnvironments, sourceLevel, type SourceDirectory, type SourcePolicy, type SourceRule } from '@dory/shared/types/source-scope';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { DatabaseTypeIcon } from '../../connections/components/database-type-icon';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { grantFor, grantRows, policyFromGrants, singleKind, targetKinds, type TargetKind } from './source-grants';

type Choice = { id: string; name: string; type?: string };
type Targets = Record<TargetKind, Choice[]>;
type ScopeData = SourceDirectory & { policy: SourcePolicy };
type Level = SourceRule['level'];

function GrantIcon({ kind, type }: { kind?: TargetKind; type?: string }) {
    const Icon = kind === 'environments' ? Layers : kind === 'tagIds' ? Tag : kind === 'connectionIds' ? Database : ListFilter;
    return (
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
            {kind === 'connectionIds' && type ? <DatabaseTypeIcon type={type} className="max-h-5 max-w-5" /> : <Icon className="size-4" />}
        </span>
    );
}

function ScopeSelect<T extends string>({ label, value, options, change }: { label: string; value: T; options: { id: T; name: string }[]; change: (id: T) => void }) {
    return (
        <Select value={value} onValueChange={id => change(id as T)}>
            <SelectTrigger aria-label={label}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {options.map(o => (
                    <SelectItem value={o.id} key={o.id}>
                        {o.name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

function LevelSelect({ label, value, change }: { label: string; value: Level; change: (value: Level) => void }) {
    const t = useTranslations('SourceAccess');
    return <ScopeSelect label={label} value={value} options={(['read', 'write'] as const).map(id => ({ id, name: t(id) }))} change={change} />;
}

function AddGrants({ targets, rows, add, cancel }: { targets: Targets; rows: SourceRule[]; add: (rules: SourceRule[]) => void; cancel: () => void }) {
    const t = useTranslations('SourceAccess');
    const common = useTranslations('Common');
    const [kind, setKind] = useState<TargetKind>('connectionIds');
    const [search, setSearch] = useState('');
    const [ids, setIds] = useState<string[]>([]);
    const [level, setLevel] = useState<Level>('read');
    const existing = new Set(rows.filter(row => singleKind(row) === kind).map(row => row[kind][0]));
    const options = targets[kind].filter(item => !existing.has(item.id) && item.name.toLowerCase().includes(search.trim().toLowerCase()));
    return (
        <section className="space-y-3 rounded-md border p-3" aria-label={t('add')}>
            <div className="flex flex-wrap gap-2">
                <ScopeSelect
                    label={t('type')}
                    value={kind}
                    options={targetKinds.map(id => ({ id, name: t(id) }))}
                    change={next => {
                        setKind(next);
                        setIds([]);
                        setSearch('');
                    }}
                />
                <Input aria-label={t('search')} placeholder={t('search')} className="min-w-32 flex-1" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <div className="max-h-44 space-y-1 overflow-y-auto">
                {options.map(option => (
                    <label key={option.id} className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                        <Checkbox
                            checked={ids.includes(option.id)}
                            onCheckedChange={on => setIds(current => (on ? [...current, option.id] : current.filter(id => id !== option.id)))}
                        />
                        <GrantIcon kind={kind} type={option.type} />
                        <span className="min-w-0 break-words">{option.name}</span>
                    </label>
                ))}
                {!options.length && <p className="text-sm text-muted-foreground">{t('noOptions')}</p>}
            </div>
            {kind !== 'connectionIds' && <p className="text-sm text-muted-foreground">{t('dynamic')}</p>}
            <div className="flex flex-wrap items-center gap-2">
                <LevelSelect label={t('level')} value={level} change={setLevel} />
                <Button className="ms-auto" variant="ghost" onClick={cancel}>
                    {common('cancel')}
                </Button>
                <Button disabled={!ids.length} onClick={() => add(ids.map(id => grantFor(kind, id, level)))}>
                    {t('addCount', { count: ids.length })}
                </Button>
            </div>
        </section>
    );
}

async function request(url: string, body?: unknown) {
    const result = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    const data = await result.json();
    if (!result.ok) throw new Error(data.message ?? result.statusText);
    return data;
}

function ScopeEditor({ org, role, canRead, close }: { org: string; role: string; canRead: boolean; close: () => void }) {
    const t = useTranslations('SourceAccess');
    const env = useTranslations('Connections.ConnectionMetadata.EnvironmentOptions');
    const common = useTranslations('Common');
    const format = useFormatter();
    const queryClient = useQueryClient();
    const url = '/api/organization/source-access?' + new URLSearchParams({ organizationId: org, role });
    const query = useQuery<ScopeData>({ queryKey: ['source-access', org, role], queryFn: () => request(url) });
    const [draft, update] = useState<{ all: boolean; rows: SourceRule[] } | null>(null);
    const [adding, setAdding] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const mutation = useMutation({
        mutationFn: (policy: SourcePolicy) => request(url, { action: 'policy', role, policy }),
        onSuccess: async () => {
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['source-access', org] }), queryClient.invalidateQueries({ queryKey: ['organization-source-preview'] })]);
            close();
        },
    });
    if (query.isError) return <p role="alert">{t('loadError')}</p>;
    if (!query.data) return <DelayedLoader />;
    const { sources, tags, policy } = query.data;
    const { all, rows } = draft ?? { all: policy.mode === 'all', rows: grantRows(policy) };
    const targets: Targets = { connectionIds: sources, tagIds: tags, environments: sourceEnvironments.map(id => ({ id, name: env(id[0].toUpperCase() + id.slice(1)) })) };
    const objects = new Map(targetKinds.map(kind => [kind, new Map(targets[kind].map(item => [item.id, item]))]));
    function rowName(row: SourceRule) {
        const parts = targetKinds
            .filter(kind => row[kind].length)
            .map(kind => {
                const labels = row[kind].map(id => objects.get(kind)?.get(id)?.name ?? t('missing', { id }));
                const name = format.list(labels, { type: 'disjunction' });
                return singleKind(row) ? name : t('condition', { type: t(kind), name });
            });
        return format.list(parts, { type: 'conjunction' });
    }
    const nextPolicy = policyFromGrants(all, rows);
    const matches = canRead
        ? sources.flatMap(source => {
              const level = sourceLevel(nextPolicy, source);
              return level === 'none' ? [] : [{ source, level }];
          })
        : [];
    const tooMany = nextPolicy.mode === 'rules' && nextPolicy.rules.length > 100;
    const setRows = (next: SourceRule[]) => update({ all, rows: next });
    return (
        <fieldset disabled={mutation.isPending} className="flex min-h-0 flex-col gap-4">
            <div className="min-h-0 space-y-4 overflow-y-auto p-1">
                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border bg-muted/30 px-4 py-3">
                    <span>
                        <span className="block text-sm font-medium">{t('all')}</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{t('allHelp')}</span>
                    </span>
                    <Switch
                        checked={all}
                        onCheckedChange={checked => {
                            update({ all: checked, rows });
                            setAdding(false);
                        }}
                    />
                </label>
                {!all && (
                    <>
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="text-sm font-medium">{t('grants')}</h3>
                            {!adding && (
                                <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                                    <Plus />
                                    {t('add')}
                                </Button>
                            )}
                        </div>
                        {adding && (
                            <AddGrants
                                targets={targets}
                                rows={rows}
                                cancel={() => setAdding(false)}
                                add={next => {
                                    setRows([...rows, ...next]);
                                    setAdding(false);
                                }}
                            />
                        )}
                        {rows.length ? (
                            <div className="overflow-hidden rounded-lg border">
                                <Table>
                                    <TableHeader className="bg-muted/40">
                                        <TableRow>
                                            <TableHead className="ps-3">{t('target')}</TableHead>
                                            <TableHead>{t('level')}</TableHead>
                                            <TableHead className="w-10">
                                                <span className="sr-only">{t('actions')}</span>
                                            </TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {rows.map((row, i) => {
                                            const kind = singleKind(row);
                                            const name = rowName(row);
                                            return (
                                                <TableRow key={kind ? JSON.stringify([kind, row[kind][0]]) : JSON.stringify([i, row.connectionIds, row.environments, row.tagIds])}>
                                                    <TableCell className="w-full max-w-48 whitespace-normal ps-3">
                                                        <div className="flex items-center gap-2.5">
                                                            <GrantIcon kind={kind} type={kind && objects.get(kind)?.get(row[kind][0])?.type} />
                                                            <div className="min-w-0">
                                                                <div className="break-words font-medium">{name}</div>
                                                                <div className="text-xs text-muted-foreground">{t(kind ?? 'legacy')}</div>
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell>
                                                        <LevelSelect
                                                            label={t('level') + ' · ' + name}
                                                            value={row.level}
                                                            change={level => setRows(rows.map((r, index) => (index === i ? { ...r, level } : r)))}
                                                        />
                                                    </TableCell>
                                                    <TableCell>
                                                        <DropdownMenu>
                                                            <DropdownMenuTrigger asChild>
                                                                <Button variant="ghost" size="icon-sm" aria-label={t('actions') + ' · ' + name}>
                                                                    <EllipsisVertical />
                                                                </Button>
                                                            </DropdownMenuTrigger>
                                                            <DropdownMenuContent align="end">
                                                                <DropdownMenuItem onSelect={() => setRows(rows.filter((_, index) => index !== i))}>{t('remove')}</DropdownMenuItem>
                                                            </DropdownMenuContent>
                                                        </DropdownMenu>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            </div>
                        ) : (
                            <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">{t('empty')}</p>
                        )}
                    </>
                )}
                {!canRead && <p className="text-sm text-muted-foreground">{t('noRead')}</p>}
                <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="group rounded-lg border text-sm">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2.5 font-medium hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
                        {t('preview', { count: matches.length })}
                        <ChevronRight
                            aria-hidden="true"
                            className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
                        />
                    </summary>
                    {expanded && (
                        <div className="divide-y border-t px-3">
                            {!matches.length && <p className="py-3 text-muted-foreground">{t('noMatches')}</p>}
                            {matches.map(({ source, level }) => {
                                const reasons = all
                                    ? [t('all')]
                                    : rows
                                          .filter(row => row.level === level && sourceLevel({ mode: 'rules', rules: [row] }, source) === level)
                                          .map(row => {
                                              const kind = singleKind(row);
                                              return kind ? t('condition', { type: t(kind), name: rowName(row) }) : rowName(row);
                                          });
                                return (
                                    <div key={source.id} className="flex items-center gap-2.5 py-2.5">
                                        <GrantIcon kind="connectionIds" type={source.type} />
                                        <div className="min-w-0 flex-1 break-words">
                                            <p className="font-medium">{source.name}</p>
                                            <p className="text-xs leading-relaxed text-muted-foreground">{t('via', { targets: format.list(reasons) })}</p>
                                        </div>
                                        <Badge variant={level === 'read' ? 'outline' : 'secondary'}>{t(level)}</Badge>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </details>
                {tooMany && (
                    <p role="alert" className="text-sm text-destructive">
                        {t('limit')}
                    </p>
                )}
                {mutation.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {t('saveError')}
                    </p>
                )}
            </div>
            <DialogFooter className="border-t pt-4">
                <Button variant="outline" onClick={close}>
                    {common('cancel')}
                </Button>
                <Button disabled={!draft || adding || tooMany || mutation.isPending} onClick={() => mutation.mutate(nextPolicy)}>
                    {t('save')}
                </Button>
            </DialogFooter>
        </fieldset>
    );
}

export function SourceAccessDialog({
    org,
    role,
    canRead,
    close,
    restoreFocus,
}: {
    org: string;
    role: string;
    canRead: boolean;
    close: () => void;
    restoreFocus: (event: Event) => void;
}) {
    const t = useTranslations('SourceAccess');
    const common = useTranslations('Common');
    return (
        <Dialog
            open
            onOpenChange={next => {
                if (!next) close();
            }}
        >
            <DialogContent
                closeLabel={common('close')}
                onCloseAutoFocus={restoreFocus}
                aria-describedby={undefined}
                className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-2xl"
            >
                <DialogHeader>
                    <DialogTitle className="flex flex-wrap items-center gap-2 pe-6">
                        {t('title')}{' '}
                        <Badge variant="secondary" className="max-w-full whitespace-normal break-all">
                            {role}
                        </Badge>
                    </DialogTitle>
                </DialogHeader>
                <ScopeEditor org={org} role={role} canRead={canRead} close={close} />
            </DialogContent>
        </Dialog>
    );
}
