'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Cable, FileText, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { authFetch } from '@/lib/client/auth-fetch';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Switch } from '@/registry/new-york-v4/ui/switch';

const api = '/api/user/extensions';
type Kind = 'skill' | 'mcp';
type Item = { id: string; name: string; description: string; enabled: boolean; endpoint?: string };
type TestResult = { tools: { name: string; description: string }[]; truncated: boolean };
const errors = new Set(['SignIn', 'Invalid', 'McpNotApproved', 'Limit', 'NotFound', 'Busy', 'McpUnreachable']);

export function UserExtensionsPanel({ kind }: { kind: Kind }) {
    const t = useTranslations('UserExtensions');
    const skill = kind === 'skill';
    const Icon = skill ? FileText : Cable;
    const [items, setItems] = useState<Item[] | null>(null);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [endpoint, setEndpoint] = useState('');
    const [content, setContent] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');
    const [removeId, setRemoveId] = useState('');
    const [result, setResult] = useState<{ id: string; data: TestResult }>();
    const [preview, setPreview] = useState<{ id: string; content: string }>();
    const input = useRef<HTMLInputElement>(null);
    const fileSelection = useRef(0);

    useEffect(() => {
        const controller = new AbortController();
        void authFetch(`${api}?kind=${kind}`, { signal: controller.signal })
            .then(async response => {
                const payload = await response.json();
                if (!response.ok) throw new Error(response.status === 401 ? 'SignIn' : payload.code);
                if (!controller.signal.aborted) setItems(payload.items);
            })
            .catch((err: unknown) => {
                if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Failed');
            });
        return () => controller.abort();
    }, [kind]);

    async function mutate(action: string, values: Record<string, unknown>, key: string) {
        setBusy(key);
        setError('');
        setResult(undefined);
        setPreview(undefined);
        try {
            const response =
                action === 'preview'
                    ? await authFetch(`${api}?kind=skill&id=${encodeURIComponent(key)}`)
                    : await authFetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, action, ...values }) });
            const payload = await response.json();
            if (!response.ok) throw new Error(response.status === 401 ? 'SignIn' : payload.code);
            if (action === 'preview') setPreview({ id: key, content: payload.content });
            else if (action === 'test') setResult({ id: key, data: payload });
            else {
                const list = await authFetch(`${api}?kind=${kind}`);
                if (!list.ok) throw new Error('Failed');
                setItems((await list.json()).items);
                setRemoveId('');
            }
            return true;
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed');
            return false;
        } finally {
            setBusy('');
        }
    }

    async function add(event: FormEvent) {
        event.preventDefault();
        if (busy || !(await mutate('add', { name, description, value: skill ? content : endpoint }, 'add'))) return;
        setName('');
        setDescription('');
        setEndpoint('');
        setContent('');
        if (input.current) input.current.value = '';
    }

    async function loadFile(file?: File) {
        const attempt = ++fileSelection.current;
        setContent('');
        setError('');
        if (!file) return;
        try {
            if (file.name.toLowerCase() !== 'skill.md' || file.size > 16_384) throw new Error();
            const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
            if (!value.trim() || value.includes('\0')) throw new Error();
            if (attempt === fileSelection.current) setContent(value);
        } catch {
            if (attempt === fileSelection.current) setError('Invalid');
        }
    }

    return (
        <div className="space-y-6">
            <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{t(skill ? 'SkillIntro' : 'McpIntro')}</p>
            {error && (
                <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                    {t(`Errors.${errors.has(error) ? error : 'Failed'}`)}
                </div>
            )}
            <form onSubmit={add} className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                    <Icon className="size-4" aria-hidden="true" />
                    {t(skill ? 'ImportSkill' : 'AddMcp')}
                </h2>
                <fieldset disabled={Boolean(busy) || !items} className="grid gap-4 sm:grid-cols-2">
                    <label className="block space-y-1.5 text-sm">
                        <span>{t('Name')}</span>
                        <Input required maxLength={100} value={name} onChange={event => setName(event.target.value)} />
                    </label>
                    <label className="block space-y-1.5 text-sm">
                        <span>{t('Description')}</span>
                        <Input maxLength={300} value={description} onChange={event => setDescription(event.target.value)} />
                    </label>
                    {skill ? (
                        <label className="block space-y-1.5 text-sm sm:col-span-2">
                            <span>{t('SkillFile')}</span>
                            <Input ref={input} type="file" accept=".md,text/markdown,text/plain" onChange={event => void loadFile(event.target.files?.[0])} />
                        </label>
                    ) : (
                        <label className="block space-y-1.5 text-sm sm:col-span-2">
                            <span>{t('Endpoint')}</span>
                            <Input
                                required
                                type="url"
                                maxLength={2048}
                                placeholder="https://example.com/mcp"
                                value={endpoint}
                                onChange={event => setEndpoint(event.target.value)}
                            />
                        </label>
                    )}
                    {skill && content && (
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-xs sm:col-span-2" aria-label={t('Preview')}>
                            {content}
                        </pre>
                    )}
                    <div>
                        <Button type="submit" disabled={skill && !content}>
                            <Plus aria-hidden="true" />
                            {t('Save')}
                        </Button>
                    </div>
                </fieldset>
            </form>
            <section className="space-y-3" aria-label={t('Installed')}>
                <h2 className="font-semibold">{t('Installed')}</h2>
                {items?.length === 0 && <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">{t('Empty')}</p>}
                {!items && !error && (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t('Loading')}
                    </p>
                )}
                {items?.map(item => (
                    <div key={item.id} className="space-y-3 rounded-xl border p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0 space-y-1 break-words">
                                <h3 className="font-medium">{item.name}</h3>
                                {item.description && <p className="text-sm text-muted-foreground">{item.description}</p>}
                                {item.endpoint && <code className="text-xs text-muted-foreground">{item.endpoint}</code>}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Switch
                                    aria-label={`${t('Enabled')}: ${item.name}`}
                                    checked={item.enabled}
                                    disabled={Boolean(busy)}
                                    onCheckedChange={enabled => void mutate('enable', { id: item.id, enabled }, item.id)}
                                />
                                {skill && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        aria-expanded={preview?.id === item.id}
                                        disabled={Boolean(busy)}
                                        onClick={() => (preview?.id === item.id ? setPreview(undefined) : void mutate('preview', {}, item.id))}
                                    >
                                        {t('Preview')}
                                    </Button>
                                )}
                                {!skill && (
                                    <Button variant="outline" size="sm" disabled={Boolean(busy) || !item.enabled} onClick={() => void mutate('test', { id: item.id }, item.id)}>
                                        {busy === item.id ? t('Loading') : t('Test')}
                                    </Button>
                                )}
                                <Button variant="ghost" size="icon" aria-label={`${t('Remove')}: ${item.name}`} disabled={Boolean(busy)} onClick={() => setRemoveId(item.id)}>
                                    <Trash2 aria-hidden="true" />
                                </Button>
                            </div>
                        </div>
                        {removeId === item.id && (
                            <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
                                <span>{t('ConfirmRemove')}</span>
                                <Button variant="destructive" size="sm" disabled={Boolean(busy)} onClick={() => void mutate('remove', { id: item.id }, item.id)}>
                                    {t('Remove')}
                                </Button>
                                <Button variant="outline" size="sm" onClick={() => setRemoveId('')}>
                                    {t('Cancel')}
                                </Button>
                            </div>
                        )}
                        {preview?.id === item.id && (
                            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-xs" aria-label={t('Preview')}>
                                {preview.content}
                            </pre>
                        )}
                        {result?.id === item.id && (
                            <div className="space-y-2 border-t pt-3" role="status">
                                <p className="text-sm font-medium">{t('Connected')}</p>
                                {result.data.tools.length ? (
                                    <ul className="max-h-64 space-y-2 overflow-auto text-sm">
                                        {result.data.tools.map((tool, index) => (
                                            <li key={`${tool.name}:${index}`} className="break-words">
                                                <code>{tool.name}</code>
                                                {tool.description && <p className="text-xs text-muted-foreground">{tool.description}</p>}
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="text-sm text-muted-foreground">{t('NoTools')}</p>
                                )}
                                {result.data.truncated && <p className="text-xs text-muted-foreground">{t('Truncated')}</p>}
                            </div>
                        )}
                    </div>
                ))}
            </section>
        </div>
    );
}
