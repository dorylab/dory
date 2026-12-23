'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileArchive, FolderOpen, LoaderCircle, ShieldAlert, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { AppSnapshot, LocalCandidate, LocalImportKind, Manifest } from '@getdory/app-protocol';

import { appsKey, useAppError } from '@/lib/apps/client';
import { capabilityLabels } from '@/lib/apps/permissions';
import { useAppsClient, useServerApps } from '@/lib/apps/transport';
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Progress } from '@/registry/new-york-v4/ui/progress';
import { BackendPermissions } from './backend-settings';

export function NativeApproval({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
    const t = useTranslations('AppCenter');
    const server = useServerApps();
    return (
        <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <Checkbox className="mt-0.5" checked={checked} onCheckedChange={value => onChange(value === true)} />
            {t(server ? 'approveNativeServer' : 'approveNativeDesktop')}
        </label>
    );
}

function permissions(app: Manifest) {
    return app.type === 'datasource' ? [...app.driver.capabilities, ...app.driver.methods] : app.permissions;
}

function Review({ candidate, previous }: { candidate: LocalCandidate; previous?: Manifest }) {
    const { manifest } = candidate;
    const t = useTranslations('AppCenter');
    const old = previous ? new Set<string>(permissions(previous)) : undefined;
    const features = manifest.type === 'datasource' ? manifest.driver.capabilities : manifest.permissions;
    const grants = [
        ...features.map(id => ({ id, label: t(capabilityLabels[id]) })),
        ...(manifest.type === 'datasource' ? manifest.driver.methods.map(id => ({ id, label: id })) : []),
    ];
    return (
        <div className="min-w-0 space-y-4 text-sm wrap-anywhere">
            <div className="space-y-1 rounded-lg border bg-muted/30 p-3">
                <p className="font-medium">
                    <bdi>{manifest.name}</bdi> · {previous && 'v' + previous.version + ' → '}v{manifest.version}
                </p>
                <p className="text-muted-foreground">
                    {manifest.id} · {t('publisher')} · {manifest.publisher}
                </p>
                <p>{manifest.type === 'datasource' ? manifest.driver.name + ' · ' + manifest.driver.id : manifest.target.drivers.join(' · ')}</p>
                <p className="font-mono text-xs text-muted-foreground">SHA-256 {candidate.contentSha256}</p>
            </div>
            {grants.length > 0 && (
                <div className="space-y-2">
                    <p className="font-medium">{t(manifest.type === 'datasource' ? 'driverCapabilities' : 'connectionPermissions')}</p>
                    <ul className="flex flex-wrap gap-1.5">
                        {grants.map(({ id, label }) => (
                            <li className="min-w-0" key={id}>
                                <Badge className="max-w-full whitespace-normal" variant={old && !old.has(id) ? 'default' : 'secondary'}>
                                    {old && !old.has(id) && '+ '}
                                    {label}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {manifest.backend && <BackendPermissions backend={manifest.backend} previous={previous?.backend} />}
            {previous && <p className="text-muted-foreground">{t('closeSessions')}</p>}
        </div>
    );
}

type Selection = { kind: LocalImportKind; files: File[]; controller: AbortController };

export function LocalInstall({ apps, appId }: { apps: AppSnapshot; appId?: string }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const server = useServerApps();
    const bridge = useAppsClient();
    const client = useQueryClient();
    const errorLabel = useAppError();
    const folder = useRef<HTMLInputElement>(null);
    const archive = useRef<HTMLInputElement>(null);
    const active = useRef<{ controller: AbortController; token?: string } | null>(null);
    const [percent, setPercent] = useState(0);
    const [approved, setApproved] = useState(false);
    const [trustChange, setTrustChange] = useState<boolean | null>(null);

    const discard = useCallback(() => {
        const current = active.current;
        active.current = null;
        current?.controller.abort();
        if (current?.token) void bridge?.cancelImport?.(current.token).catch(() => {});
    }, [bridge]);
    useEffect(() => discard, [discard]);

    const upload = useMutation({
        networkMode: 'always',
        gcTime: 0,
        async mutationFn({ kind, files, controller }: Selection) {
            const candidate = server ? await server.uploadImport(kind, files, controller.signal, setPercent) : await bridge?.pickImport?.(kind);
            if (!candidate) return null;
            if (active.current?.controller !== controller || (appId && candidate.manifest.id !== appId)) {
                await bridge?.cancelImport?.(candidate.token).catch(() => {});
                throw Error('LOCAL_APP_MISMATCH');
            }
            active.current.token = candidate.token;
            return candidate;
        },
    });
    const candidate = upload.data;
    const previous = apps.installed.find(app => app.manifest.id === candidate?.manifest.id)?.manifest;
    const native = candidate?.manifest.type === 'datasource';
    const trust = useMutation({
        networkMode: 'always',
        mutationFn: (enabled: boolean) => bridge!.setNativeTrust!(enabled),
        onSuccess: async () => {
            await client.invalidateQueries({ queryKey: appsKey });
            setTrustChange(null);
        },
    });
    const install = useMutation({
        networkMode: 'always',
        gcTime: 0,
        async mutationFn() {
            if (!candidate || candidate.token !== active.current?.token) throw Error('IMPORT_EXPIRED');
            await bridge!.approveImport!(candidate.token, native && approved);
            active.current = null;
        },
        onSettled: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    // The Web host finishes activation asynchronously. Release the file selection
    // once the snapshot confirms it, including when another admin later uninstalls.
    const installed = install.isSuccess && previous?.version === candidate?.manifest.version;
    const clearSelection = upload.reset;
    const clearInstallation = install.reset;
    useEffect(() => {
        if (installed) {
            clearSelection();
            clearInstallation();
        }
    }, [installed, clearSelection, clearInstallation]);
    if (!apps.capabilities?.canManageApps || (!server && !bridge?.pickImport) || !bridge?.approveImport || !bridge.setNativeTrust) return null;

    function reset() {
        discard();
        upload.reset();
        install.reset();
        trust.reset();
        setTrustChange(null);
        setPercent(0);
        setApproved(false);
    }
    function begin(kind: LocalImportKind, list?: FileList | null) {
        if (server && !list?.length) return;
        reset();
        const controller = new AbortController();
        active.current = { controller };
        upload.mutate({ kind, files: Array.from(list ?? []), controller });
    }

    const action = appId ? 'localUpdate' : 'localInstall';
    const failure = upload.error ?? trust.error ?? install.error ?? (install.isSuccess && candidate && apps.failures?.[candidate.manifest.id]);
    const changingTrust = trustChange !== null;
    // Desktop pickImport stays pending while the native picker is open, even if the user cancels.
    const uploading = Boolean(server) && upload.isPending;
    const open = changingTrust || (!installed && Boolean(uploading || candidate || failure));
    const pending = trust.isPending || install.isPending;
    const checkTrust = native && !apps.nativeTrust;
    const status = install.isPending || install.isSuccess ? 'installing' : server && percent < 100 ? 'localUploading' : 'verifying';
    const trustHint = server ? 'nativeTrustServer' : 'nativeTrustDesktop';
    const reviewHint = server ? 'localServerHint' : 'localDesktopHint';
    return (
        <>
            {server && (
                <>
                    <input
                        type="file"
                        hidden
                        accept=".doryapp"
                        ref={archive}
                        data-testid="local-archive"
                        onChange={event => {
                            begin('archive', event.target.files);
                            event.target.value = '';
                        }}
                    />
                    <input
                        type="file"
                        hidden
                        multiple
                        ref={folder}
                        {...{ webkitdirectory: '' }}
                        data-testid="local-folder"
                        onChange={event => {
                            begin('folder', event.target.files);
                            event.target.value = '';
                        }}
                    />
                </>
            )}
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" size="sm" disabled={upload.isPending} data-testid="local-install">
                        <Upload />
                        {t(action)}
                        <ChevronDown className="text-muted-foreground" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => (server ? folder.current?.click() : begin('folder'))}>
                        <FolderOpen />
                        {t('localFolder')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => (server ? archive.current?.click() : begin('archive'))}>
                        <FileArchive />
                        {t('localArchive')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        onSelect={() => {
                            reset();
                            setTrustChange(!apps.nativeTrust);
                        }}
                    >
                        <ShieldAlert />
                        {t(apps.nativeTrust ? 'disableNativeTrust' : 'enableNativeTrust')}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <AlertDialog
                open={open}
                onOpenChange={open => {
                    if (!open && !pending) reset();
                }}
            >
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t(changingTrust ? (trustChange ? 'enableNativeTrust' : 'disableNativeTrust') : action)}</AlertDialogTitle>
                        <AlertDialogDescription>{t(changingTrust ? (trustChange ? trustHint : 'nativeTrustOffHint') : reviewHint)}</AlertDialogDescription>
                    </AlertDialogHeader>
                    {!changingTrust && !install.isSuccess && !install.isPending && candidate && (
                        <>
                            <Review candidate={candidate} previous={previous} />
                            {candidate?.manifest.apiVersion === 2 && <p className="text-sm">{t('remoteWarning')}</p>}
                            {checkTrust ? <p className="text-sm">{t('nativeTrustRequired')}</p> : native && <NativeApproval checked={approved} onChange={setApproved} />}
                        </>
                    )}
                    {!failure && !changingTrust && (uploading || install.isPending || install.isSuccess) && (
                        <div role="status" className="flex items-center gap-2 text-sm">
                            <LoaderCircle className="size-4 animate-spin text-primary" />
                            {t(status)}
                            {status === 'localUploading' && (
                                <>
                                    <Progress className="flex-1" value={percent} aria-label={t(status)} />
                                    {percent}%
                                </>
                            )}
                        </div>
                    )}
                    {failure && (
                        <div role="alert" className="space-y-2 text-sm text-destructive">
                            <p>{String(failure).endsWith('MESSAGE_TOO_LARGE') ? t('localTooLarge') : errorLabel(failure)}</p>
                            {String(failure).endsWith('LOCAL_BUILD_REQUIRED') && (
                                <code className="block rounded-md bg-muted px-3 py-2 text-foreground">
                                    npm run build -- --target {server && apps.platform !== 'darwin' ? 'web' : 'desktop'}
                                </code>
                            )}
                        </div>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={pending}>{install.isSuccess || install.error || upload.error ? t('localClose') : tc('Cancel')}</AlertDialogCancel>
                        {changingTrust ? (
                            <Button type="button" disabled={pending} onClick={() => trust.mutate(trustChange)}>
                                {t(trustChange ? 'enable' : 'disable')}
                            </Button>
                        ) : (
                            candidate &&
                            !install.isSuccess &&
                            !install.error &&
                            !install.isPending &&
                            (checkTrust ? (
                                <Button type="button" onClick={() => setTrustChange(true)}>
                                    {t('enableNativeTrust')}
                                </Button>
                            ) : (
                                <Button type="button" disabled={native && !approved} onClick={() => install.mutate()}>
                                    {t(previous ? 'update' : 'install')}
                                </Button>
                            ))
                        )}
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
