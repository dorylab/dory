'use client';

import { useRef, useState } from 'react';
import type { DesktopDevBridge } from '@dory/app-host/dev-services';
import type { AppSession } from '@getdory/app-protocol';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { useAppError } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Input } from '@/registry/new-york-v4/ui/input';

export function TestService({ bridge, session, alias, reader }: { bridge: DesktopDevBridge; session: AppSession; alias: string; reader: boolean }) {
    const t = useTranslations('AppDevelopment');
    const b = useTranslations('AppBackend');
    const label = useAppError();
    const apiKey = useRef<HTMLInputElement>(null);
    const [privateNetwork, setPrivate] = useState(false);
    const [origin, setOrigin] = useState('');
    const [consent, allow] = useState(false);
    const sid = session.sessionId;
    const service = session.manifest.backend?.services?.[alias];
    const target = useQuery({
        queryKey: ['app-dev-service', sid, alias],
        queryFn: () => bridge.developmentService(sid, alias),
        gcTime: 0,
        retry: false,
        networkMode: 'always',
    });
    const save = useMutation({
        networkMode: 'always',
        gcTime: 0,
        // Never put credentials into the mutation cache or the query key.
        mutationFn: async () => {
            const secret = apiKey.current?.value;
            if (apiKey.current) apiKey.current.value = '';
            if (target.data) return bridge.developmentService(sid, alias, null);
            if (!consent) throw Error('FORBIDDEN');
            return bridge.developmentService(sid, alias, { origin, privateNetwork, secret, allowExport: true });
        },
        onSuccess: async () => {
            allow(false);
            setOrigin('');
            setPrivate(false);
            await target.refetch();
        },
    });
    if (!service) return null;
    return (
        <section className="max-w-xl space-y-2">
            <p className="font-medium">
                {service.title} · {target.data ?? t('mockServices')}
            </p>
            {Object.entries(service.operations).map(([key, op]) => (
                <code className="block text-muted-foreground" key={key}>
                    {alias}.{key} · {op.method} {op.path}
                </code>
            ))}
            {!reader &&
                !target.isPending &&
                !target.error &&
                (target.data ? (
                    <Button size="sm" variant="outline" onClick={() => save.mutate()} disabled={save.isPending}>
                        {b('unbind')}
                    </Button>
                ) : (
                    <details>
                        <summary className="cursor-pointer">{t('testService')}</summary>
                        <form
                            className="mt-3 grid gap-2"
                            autoComplete="off"
                            onSubmit={e => {
                                e.preventDefault();
                                save.mutate();
                            }}
                        >
                            <p>{t('testScope')}</p>
                            <Input
                                type="url"
                                required
                                value={origin}
                                onChange={e => {
                                    setOrigin(e.target.value);
                                    allow(false);
                                }}
                                placeholder="https://api.example.com"
                                aria-label={b('endpoint')}
                            />
                            {service.authentication === 'bearer' && (
                                <Input ref={apiKey} required autoComplete="new-password" type="password" placeholder={b('token')} aria-label={b('token')} />
                            )}
                            <label className="flex items-center gap-2">
                                <Checkbox
                                    checked={privateNetwork}
                                    onCheckedChange={v => {
                                        setPrivate(v === true);
                                        allow(false);
                                    }}
                                />
                                {b('private')}
                            </label>
                            <label className="flex items-center gap-2">
                                <Checkbox checked={consent} onCheckedChange={v => allow(v === true)} />
                                {t('testConsent', { app: session.manifest.name, connection: session.connection.name, service: service.title, origin: origin || '…' })}
                            </label>
                            <Button type="submit" size="sm" disabled={!consent || save.isPending}>
                                {b('allow')}
                            </Button>
                        </form>
                    </details>
                ))}
            {(target.error || save.error) && (
                <p role="alert" className="text-destructive">
                    {label(target.error ?? save.error)}
                </p>
            )}
        </section>
    );
}
