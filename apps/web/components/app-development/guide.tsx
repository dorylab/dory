'use client';

import { useMutation } from '@tanstack/react-query';
import { BookOpen, Check, Copy, ExternalLink, Sparkles, Terminal } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/registry/new-york-v4/ui/button';
import snippets from './guide.json';

function CopyButton({ text, label, primary = false }: { text: string; label: string; primary?: boolean }) {
    const t = useTranslations('AppDevelopment');
    const copy = useMutation({ mutationFn: () => navigator.clipboard.writeText(text), networkMode: 'always', retry: false });
    return (
        <>
            <Button size="sm" variant={primary ? 'default' : 'outline'} aria-label={label} onClick={() => copy.mutate()} disabled={copy.isPending} onBlur={() => copy.reset()}>
                {copy.isSuccess ? <Check /> : <Copy />}
                <span>{label}</span>
                <span aria-live="polite" className="sr-only">
                    {copy.isSuccess ? t('copyDone') : ''}
                </span>
            </Button>
            {copy.isError && (
                <div role="alert" className="w-full space-y-1 text-sm">
                    {t('copyFailed')}
                    <pre className="whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs select-all">{text}</pre>
                </div>
            )}
        </>
    );
}

export function DeveloperGuide() {
    const t = useTranslations('AppDevelopment');
    const locale = useLocale();
    const { task, install, create, docs } = snippets[locale === 'zh' || locale === 'ja' || locale === 'es' ? locale : 'en'];

    return (
        <div key={locale} className="grid gap-4 lg:grid-cols-2" data-testid="app-developer-guide">
            <section className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5 text-card-foreground">
                <h2 className="flex items-center gap-2 font-medium">
                    <Sparkles className="size-4 text-primary" />
                    {t('agentTitle')}
                </h2>
                <p className="flex-1 text-sm leading-relaxed text-muted-foreground">{task}</p>
                <div className="flex flex-wrap gap-2">
                    <CopyButton text={task} label={t('copyTask')} primary />
                    <CopyButton text={install} label={t('copyInstall')} />
                    <Button asChild variant="ghost" size="sm">
                        <a href={docs} target="_blank" rel="noreferrer">
                            <BookOpen />
                            {t('guide')}
                        </a>
                    </Button>
                </div>
            </section>
            <section className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5 text-card-foreground">
                <h2 className="flex items-center gap-2 font-medium">
                    <Terminal className="size-4 text-primary" />
                    {t('manualTitle')}
                </h2>
                <p className="text-sm text-muted-foreground">{t('manualHint')}</p>
                <pre className="mb-auto max-w-full overflow-x-auto rounded-md bg-muted p-3 text-xs leading-relaxed">
                    <code>{create}</code>
                </pre>
                <div className="flex flex-wrap gap-2">
                    <CopyButton text={create} label={t('copyCreate')} />
                    <Button asChild variant="ghost" size="sm">
                        <a href={docs + '/examples'} target="_blank" rel="noreferrer">
                            {t('examples')}
                            <ExternalLink />
                        </a>
                    </Button>
                </div>
            </section>
        </div>
    );
}
