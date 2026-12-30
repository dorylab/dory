'use client';

import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useSetAtom } from 'jotai';
import type { ConnectionAppManifest } from '@getdory/app-protocol';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { DatabaseTypeIcon, getDatabaseTypeMeta } from '@/app/(app)/[organization]/connections/components/database-type-icon';
import { useConnections } from '@/app/(app)/[organization]/connections/hooks/use-connections';
import { connectionOpenAtom, connectionStatusAtom } from '@/app/(app)/[organization]/connections/states';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { canUseConnectionApp, connectionAppPath } from '@/lib/apps/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogFooter, DialogDescription } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

export function OpenConnectionApp({ manifest }: { manifest: ConnectionAppManifest }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const [open, setOpen] = useState(false);
    const { organization } = useParams<{ organization: string }>();
    const router = useRouter();
    const access = useCurrentOrganizationAccess();
    const allowed = access.isSuccess && access.data.permissions.workspace.read && access.data.permissions.connection.read && access.data.permissions.data.read;
    const sources = useConnections(access.data?.organizationId, allowed && open);
    const setStatus = useSetAtom(connectionStatusAtom);
    const setCurrent = useSetAtom(currentConnectionAtom);
    const setDialog = useSetAtom(connectionOpenAtom);
    const [selected, setSelected] = useState('');
    if (!allowed) return null;
    const options = sources.data?.filter(({ connection }) => canUseConnectionApp(manifest, connection, access.data)) ?? [];
    const active = options.find(item => item.connection.id === selected);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <Button type="button" size="sm" onClick={() => setOpen(true)}>
                {t('open')}
            </Button>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t('openApp', { name: manifest.name })}</DialogTitle>
                    <DialogDescription>{t('chooseConnection', { databases: manifest.target.drivers.map(id => getDatabaseTypeMeta(id).label).join(' · ') })}</DialogDescription>
                </DialogHeader>
                {sources.isError ? (
                    <Button type="button" variant="outline" onClick={() => void sources.refetch()}>
                        {t('retry')}
                    </Button>
                ) : sources.isPending ? (
                    <DelayedLoader />
                ) : options.length ? (
                    <Select value={active ? selected : ''} onValueChange={value => value !== null && setSelected(value)}>
                        <SelectTrigger className="w-full" aria-label={t('connection')}>
                            <SelectValue placeholder={t('selectConnection')} />
                        </SelectTrigger>
                        <SelectContent>
                            {options.map(({ connection }) => (
                                <SelectItem key={connection.id} value={connection.id}>
                                    <span aria-hidden>
                                        <DatabaseTypeIcon type={connection.type} className="max-h-4 max-w-4" />
                                    </span>
                                    {connection.name} · {getDatabaseTypeMeta(connection.type).label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                ) : (
                    <p className="text-sm text-muted-foreground">{t('noConnections')}</p>
                )}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                        {tc('Cancel')}
                    </Button>
                    {sources.isSuccess &&
                        (options.length ? (
                            <Button
                                type="button"
                                disabled={!active}
                                onClick={() => {
                                    if (!active) return;
                                    setOpen(false);
                                    router.push(connectionAppPath(organization, active.connection.id, manifest));
                                }}
                            >
                                {t('open')}
                            </Button>
                        ) : (
                            access.data.permissions.connection.create && (
                                <Button
                                    type="button"
                                    onClick={() => {
                                        setOpen(false);
                                        setCurrent(null);
                                        setStatus('New');
                                        setDialog(true);
                                    }}
                                >
                                    {t('newConnection')}
                                </Button>
                            )
                        ))}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
