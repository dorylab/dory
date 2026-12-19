'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { wholeFolder, type SyncRule, type SyncEntry } from '@dory/shared/utils/knowledge-sync-selection';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { SyncSelectionTree } from './sync-selection-tree';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { hasDirectoryPicker, readDirectory, readDirectoryInput, rememberedDirectory, saveDirectoryHandle, readLocalSnapshot, type LocalTree } from './local-folder';
import type { KnowledgeConnectorView } from './linear-connector-dialog';

import { useConnectorError } from './use-connector-error';

type Props = { organization: string; knowledgeModelId: string; onClose: () => void; onConnected: () => void };

export function LocalFolderDialog({
    organization,
    knowledgeModelId,
    connector,
    syncOnly,
    onClose,
    onConnected,
}: Props & { syncOnly?: boolean; connector?: Extract<KnowledgeConnectorView, { provider: 'local' }> }) {
    const t = useTranslations('Knowledge.Connections');
    const connectorError = useConnectorError();
    const input = useRef<HTMLInputElement>(null);
    const previous = connector ? (connector.syncSelection ?? wholeFolder) : undefined;
    const [rules, setRules] = useState<SyncRule[]>(previous ?? []);
    const choose = useMutation({
        mutationFn: async (source: Promise<LocalTree>) => {
            const tree = await source;
            if (connector && tree.name !== connector.displayName) throw new Error(t('WrongFolder', { name: connector.displayName }));
            return tree;
        },
    });
    const saved = useQuery({
        queryKey: ['local-directory-permission', organization, knowledgeModelId, connector?.id],
        queryFn: async () => {
            const handle = await rememberedDirectory(connector!.id);
            return handle ? readDirectory(handle) : null;
        },
        enabled: Boolean(connector),
        refetchOnMount: 'always',
        gcTime: 0,
    });
    const tree = choose.data ?? saved.data;
    const sync = useMutation({
        mutationFn: async () => {
            if (!tree) throw new Error(t('ChooseFolder'));
            const data = await readLocalSnapshot(tree, rules, t);
            if (connector && data.name !== connector.displayName) throw new Error(t('WrongFolder', { name: connector.displayName }));
            const { id } = await executeActionClient<{ id: string }>(
                'knowledge.syncLocalFolder',
                {
                    knowledgeModelId,
                    connectorId: connector?.id,
                    revision: connector?.configRevision,
                    name: data.name,
                    syncSelection: rules,
                    files: data.files,
                    directories: data.directories,
                },
                { organizationId: organization },
            );
            if (data.handle) await saveDirectoryHandle(id, data.handle).catch(() => toast.info(t('Reselect')));
        },
        onSuccess: onConnected,
        onError: error => {
            if (connector && ['NotAllowedError', 'NotFoundError'].includes(error.name)) void saved.refetch();
        },
    });
    const error = choose.error ?? sync.error;
    return (
        <Dialog open onOpenChange={v => !v && !sync.isPending && onClose()}>
            <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{connector?.displayName ?? t('Local')}</DialogTitle>
                    <DialogDescription>{connector && !saved.data ? t('Reselect') : t('LocalScope')}</DialogDescription>
                </DialogHeader>
                <input
                    type="file"
                    ref={input}
                    {...{ webkitdirectory: '' }}
                    multiple
                    hidden
                    onChange={e => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = '';
                        if (files.length) choose.mutate(readDirectoryInput(files, t));
                    }}
                />
                {error && error.name !== 'AbortError' && (
                    <p role="alert" className="text-sm text-destructive">
                        {connectorError(error)}
                    </p>
                )}
                {tree && !syncOnly && (
                    <SyncSelectionTree
                        key={choose.submittedAt}
                        rootName={tree.name}
                        list={tree.list}
                        rules={rules}
                        previous={previous}
                        onChange={setRules}
                        disabled={sync.isPending}
                    />
                )}
                {!tree && (
                    <Button disabled={choose.isPending || saved.isLoading} onClick={() => (hasDirectoryPicker() ? choose.mutate(readDirectory()) : input.current?.click())}>
                        {t('ChooseFolder')}
                    </Button>
                )}
                {tree && (
                    <Button disabled={sync.isPending || !rules.some(r => r.include)} onClick={() => sync.mutate()}>
                        {sync.isPending ? t('Syncing') : t(syncOnly ? 'Sync' : 'SyncSelected')}
                    </Button>
                )}
            </DialogContent>
        </Dialog>
    );
}

export function DriveFolderDialog({
    organization,
    knowledgeModelId,
    onClose,
    onConnected,
    connector,
}: Props & { connector?: Extract<KnowledgeConnectorView, { provider: 'drive' }> }) {
    const t = useTranslations('Knowledge.Connections');
    const connectorError = useConnectorError();
    const [draft, setRules] = useState<SyncRule[]>();
    const rootId = connector?.driveFolderId ?? 'root';
    const reconnectOnly = Boolean(connector && !connector.canEditScope);
    const options = { organizationId: organization };
    const begin = useMutation({ mutationFn: () => executeActionClient<{ id: string; url: string }>('knowledge.beginDriveAuthorization', { knowledgeModelId }, options) });
    // Each picker consumes its own session when a folder is saved.
    const pickerId = useId();
    const saved = useQuery({
        queryKey: ['drive-picker-session', organization, knowledgeModelId, pickerId],
        queryFn: () => executeActionClient<{ id: string | null }>('knowledge.resumeDriveAuthorization', { knowledgeModelId, reauthorize: reconnectOnly }, options),
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    const pendingTab = useRef<Window | null>(null);
    useEffect(() => () => pendingTab.current?.close(), []);

    function openAuthorization() {
        setRules(undefined);
        connect.reset();
        const bridge = window.authBridge;
        // Reserve the tab during the click, before the server creates the OAuth session.
        const tab = bridge?.openExternal ? null : window.open('about:blank', '_blank');
        if (tab) {
            tab.opener = null;
            tab.document.title = t('OpeningGoogle');
            tab.document.body.textContent = t('OpeningGoogle');
            pendingTab.current = tab;
        }
        begin.mutate(undefined, {
            onSuccess: ({ url }) => {
                pendingTab.current = null;
                if (bridge?.openExternal) {
                    void bridge.openExternal(url).catch(() => {
                        // The same authorization URL is available in the dialog.
                    });
                } else if (tab && !tab.closed) {
                    tab.location.replace(url);
                }
            },
            onError: () => {
                tab?.close();
                pendingTab.current = null;
            },
        });
    }

    const resumedId = !reconnectOnly && begin.isIdle ? saved.data?.id : null;
    const id = begin.data?.id ?? resumedId;
    const status = useQuery({
        queryKey: ['drive-authorization', organization, knowledgeModelId, id],
        enabled: Boolean(begin.data?.id),
        queryFn: () => executeActionClient<{ status: 'ready' | 'pending' | 'cancelled' }>('knowledge.driveAuthorizationStatus', { knowledgeModelId, id }, options),
        refetchInterval: q => (q.state.status !== 'error' && q.state.data?.status !== 'ready' && q.state.data?.status !== 'cancelled' ? 2000 : false),
        retry: false,
    });
    const ready = Boolean(resumedId) || status.data?.status === 'ready';
    const scope = useQuery({
        queryKey: ['drive-edit-selection', organization, knowledgeModelId, connector?.id, connector?.configRevision, id],
        enabled: ready && Boolean(connector?.canEditScope),
        queryFn: ({ signal }) =>
            executeActionClient<{ rules: SyncRule[] }>('knowledge.getDriveSelection', { knowledgeModelId, id, connectorId: connector!.id }, { ...options, signal }),
        retry: false,
        staleTime: Infinity,
        gcTime: 0,
    });
    const previous = scope.data?.rules;
    const rules = draft ?? previous ?? [];
    const loadingScope = connector?.canEditScope && !scope.data;
    const connect = useMutation({
        mutationFn: () =>
            executeActionClient(
                'knowledge.connectDriveFolder',
                { knowledgeModelId, id, folderId: rootId, connectorId: connector?.id, revision: connector?.configRevision, syncSelection: reconnectOnly ? undefined : rules },
                options,
            ),
        onSuccess: onConnected,
    });
    const error = begin.error ?? status.error ?? connect.error ?? (begin.isIdle ? saved.error : null);
    return (
        <Dialog open onOpenChange={v => !v && !connect.isPending && onClose()}>
            <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Google Drive</DialogTitle>
                    <DialogDescription>{t('DriveScope')}</DialogDescription>
                </DialogHeader>
                {ready ? (
                    <>
                        {loadingScope &&
                            (scope.isError ? (
                                <div>
                                    <p role="alert" className="text-sm text-destructive">
                                        {connectorError(scope.error)}
                                    </p>
                                    <Button variant="outline" size="sm" onClick={() => void scope.refetch()}>
                                        {t('RetryDriveFolders')}
                                    </Button>
                                </div>
                            ) : (
                                <DelayedLoader label={t('RangeLoading')} />
                            ))}
                        {!loadingScope && !reconnectOnly && (
                            <SyncSelectionTree
                                key={id}
                                rootName={connector?.displayName ?? t('MyDrive')}
                                previous={previous}
                                rules={rules}
                                onChange={setRules}
                                disabled={connect.isPending}
                                list={async (parent, signal) =>
                                    (
                                        await executeActionClient<{ entries: SyncEntry[] }>(
                                            'knowledge.listDriveEntries',
                                            { knowledgeModelId, id, folderId: parent || rootId },
                                            { ...options, signal },
                                        )
                                    ).entries
                                }
                            />
                        )}
                        {!reconnectOnly && (
                            <Button variant="link" size="sm" disabled={connect.isPending} onClick={openAuthorization}>
                                {t('ChangeDriveAccount')}
                            </Button>
                        )}
                        <Button disabled={connect.isPending || loadingScope || (!reconnectOnly && !rules.some(r => r.include))} onClick={() => connect.mutate()}>
                            {reconnectOnly ? t('Authorize') : t('SyncSelected')}
                        </Button>
                    </>
                ) : begin.isIdle && saved.isPending ? (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t('CheckingDriveAccount')}
                    </p>
                ) : begin.isIdle && saved.isError ? (
                    <Button variant="outline" onClick={() => void saved.refetch()}>
                        {t('RetryDriveFolders')}
                    </Button>
                ) : begin.data && !status.isError && status.data?.status !== 'cancelled' ? (
                    <>
                        <p role="status" className="text-sm text-muted-foreground">
                            {t('WaitingForGoogle')}
                        </p>
                        <Button asChild variant="outline">
                            <a href={begin.data.url} target="_blank" rel="noopener noreferrer">
                                {t('Authorize')}
                            </a>
                        </Button>
                    </>
                ) : (
                    <Button disabled={begin.isPending} onClick={openAuthorization}>
                        {begin.isPending ? t('OpeningGoogle') : t('ConnectGoogle')}
                    </Button>
                )}
                {status.data?.status === 'cancelled' && (
                    <p role="alert" className="text-sm text-destructive">
                        {t('DriveAuthorizationIncomplete')}
                    </p>
                )}
                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {connectorError(error)}
                    </p>
                )}
            </DialogContent>
        </Dialog>
    );
}
