'use client';

import { useMutation } from '@tanstack/react-query';
import { FlaskConical, Square, Terminal } from 'lucide-react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { devPath } from '@/lib/apps/development';
import { useAppError } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { useDevelopment } from './host';

export function DevelopmentProjects() {
    const dev = useDevelopment();
    const { organization } = useParams<{ organization: string }>();
    const t = useTranslations('AppDevelopment');
    const center = useTranslations('AppCenter');
    const label = useAppError();
    const stop = useMutation({ mutationFn: (id: string) => dev!.bridge.stop(id), networkMode: 'always' });
    if (!dev) return null;
    if (dev.loading) return <DelayedLoader />;
    if (dev.error)
        return (
            <Button variant="outline" size="sm" onClick={dev.reload}>
                {center('retry')}
            </Button>
        );
    const active = dev.projects.filter(item => item.status === 'ready');
    return (
        <div className="space-y-3">
            <h2 className="font-medium">{t('localProjects')}</h2>
            {!active.length && (
                <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-10 text-center">
                    <Terminal className="size-6 text-muted-foreground" />
                    <p className="max-w-lg text-sm text-muted-foreground">{t('start')}</p>
                    <pre className="max-w-full overflow-auto rounded-md bg-muted px-4 py-3 text-left text-xs leading-relaxed">
                        <code>{'npx @getdory/create-app@latest my-first-app --template event-explorer --yes\ncd my-first-app\nnpm run dev'}</code>
                    </pre>
                </div>
            )}
            {stop.error && (
                <p role="alert" className="text-sm text-destructive">
                    {label(stop.error)}
                </p>
            )}
            {active.map(({ manifest, id, project, error, live }) => (
                <div key={id} className="flex flex-wrap items-center gap-4 rounded-lg border p-4">
                    <FlaskConical className="size-5 text-primary" />
                    <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 text-sm font-medium">
                            <span className="truncate">{manifest.name}</span>
                            <Badge variant="secondary">DEV</Badge>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                            {manifest.id} · {manifest.version} · {center(manifest.type === 'datasource' ? 'dataSourceApp' : 'connectionApp')} ·{' '}
                            {t(manifest.type === 'datasource' ? 'driver' : live ? 'live' : 'sample')}
                        </p>
                        <code className="block truncate text-xs text-muted-foreground" title={project}>
                            {project}
                        </code>
                        {error && <p className="truncate text-xs text-destructive">{error}</p>}
                    </div>
                    <Button size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate(id)}>
                        <Square />
                        {t('stop')}
                    </Button>
                    <Button size="sm" asChild>
                        <Link href={devPath(organization, id, manifest.workspace.defaultView)}>{center('open')}</Link>
                    </Button>
                </div>
            ))}
        </div>
    );
}
