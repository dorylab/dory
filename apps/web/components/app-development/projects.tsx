'use client';

import { useMutation } from '@tanstack/react-query';
import { FlaskConical, Square } from 'lucide-react';
import { workspaceEntry } from '@/lib/apps/workspace';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { devPath } from '@/lib/apps/development';
import { useAppError } from '@/lib/apps/client';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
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
            {!active.length && <p className="text-sm text-muted-foreground">{t('start')}</p>}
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
                    <Link href={workspaceEntry(devPath(organization, id, manifest.workspace.defaultView), manifest)} className={buttonVariants({ size: 'sm' })}>
                        {center('open')}
                    </Link>
                </div>
            ))}
        </div>
    );
}
