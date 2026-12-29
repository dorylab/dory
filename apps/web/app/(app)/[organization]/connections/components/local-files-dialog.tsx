'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ChevronDown, Database, FileSearch, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { canUploadFiles } from '@dory/shared/utils/upload-account';
import { authClient } from '@/lib/auth-client';

import { matchesFormat, fileAccept, supportedExtensions, type FileFormat } from './file-formats';
import { FileBatch, createFileSource } from './file-batch';
import { FileUploadPanel } from './file-upload-panel';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/registry/new-york-v4/ui/collapsible';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { isSuccess } from '@/lib/result';
import type { OpenedFile, LocalFileRelationManifest, LocalFilesDatasetDetailResponse, LocalFilesInspectResponse } from '@dory/shared/types/local-files';
import type { ConnectionListItem } from '@dory/shared/types/connections';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useCurrentOrganizationAccess } from '../../components/organization-context';
import { matchSavedRelations } from './local-files-relations';
import { findFileConnections, getLocalFilesDataset, inspectLocalFiles, refreshLocalFiles, updateLocalFiles } from '../api';

type LocalFilesDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSuccess?: (connectionId?: string, preview?: OpenedFile) => void;
    format?: FileFormat;
    onFileStateChange?: (state: { busy: boolean; count: number }) => void;
    mode?: 'create' | 'edit';
    connectionItem?: ConnectionListItem | null;
};

function defaultDatasetName(filePath: string) {
    const name = filePath
        .split(/[\\/]/)
        .filter(Boolean)
        .pop()
        ?.replace(/\.[^.]+$/, '');
    return name || 'Open Files';
}

function parseConnectionOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
    return {};
}

export function LocalFilesDialog({ format, onFileStateChange, open, onOpenChange, onSuccess, mode = 'create', connectionItem }: LocalFilesDialogProps) {
    const [batch, setBatch] = useState<File[] | string[]>([]);
    const [sourceTab, setSourceTab] = useState('upload');
    const [createAnother, setCreateAnother] = useState(false);
    const [matches, setMatches] = useState<{ id: string; name: string }[]>([]);
    const [filePath, setFilePath] = useState('');
    const [datasetName, setDatasetName] = useState('');
    const [saved, setSaved] = useState<LocalFilesDatasetDetailResponse | null>(null);
    const datasetId = saved?.dataset.id;
    const t = useTranslations('Connections');
    const client = useQueryClient();
    const { data: access } = useCurrentOrganizationAccess();
    const { data: session } = authClient.useSession();
    const [inspectResult, setInspectResult] = useState<LocalFilesInspectResponse | null>(null);
    const [selectedRelations, setSelectedRelations] = useState<Set<string>>(new Set());
    const [inspecting, setInspecting] = useState(false);
    const [creating, setCreating] = useState(false);
    const [loadingDataset, setLoadingDataset] = useState(false);
    const [advancedOpen, setAdvancedOpen] = useState(false);

    const canPickFile = isDesktopRuntime() && typeof window !== 'undefined' && typeof window.electron?.selectLocalFile === 'function';
    const isDesktop = isDesktopRuntime();
    const relations = inspectResult?.relations ?? [];
    const isEditMode = mode === 'edit';
    const webEdit = isEditMode && !isDesktop;
    const uploadEdit = webEdit && typeof parseConnectionOptions(connectionItem?.connection.options).uploadRevision === 'string';
    const allowUpload = !isDesktop && !isEditMode && canUploadFiles(session?.user) && ['member', 'owner', 'admin'].includes(access?.role ?? '');
    const showUpload = uploadEdit || (allowUpload && sourceTab === 'upload');
    const canBind =
        isDesktop ||
        (access?.sourceScope === null &&
            access.permissions.workspace.write &&
            access.permissions.imports.run &&
            (isEditMode ? access.permissions.connection.update : access.permissions.connection.create));
    const canRefresh = webEdit && saved && access?.permissions.imports.run && (access.sourceScope === null || access.sourceScope?.write.includes(saved.dataset.connectionId));
    const unchanged = saved && !inspectResult && saved.source.path === filePath.trim() && saved.dataset.name === datasetName.trim();
    const refresh = useMutation({
        mutationFn: refreshLocalFiles,
        retry: false,
        onSuccess: () => {
            toast.success(t('OpenFilesRefreshed'));
            finish();
        },
        onError: () => toast.error(t('OpenFilesRefreshError')),
    });
    const busy = inspecting || creating || loadingDataset || refresh.isPending;
    const needsPreview = webEdit && inspectResult?.source.path !== filePath.trim();
    const legacy = saved?.relations.some(relation => relation.mode === 'virtual');
    const canSave = Boolean(canBind && !needsPreview && datasetName.trim() && filePath.trim() && (!inspectResult || selectedRelations.size > 0) && (!isEditMode || datasetId));

    useLayoutEffect(() => {
        onFileStateChange?.({ busy, count: batch.length });
    }, [busy, batch.length, onFileStateChange]);

    const reset = () => {
        setBatch([]);
        setCreateAnother(false);
        setMatches([]);
        setSourceTab('upload');
        setFilePath('');
        setDatasetName('');
        setSaved(null);
        setInspectResult(null);
        setSelectedRelations(new Set());
        setInspecting(false);
        setCreating(false);
        setLoadingDataset(false);
        setAdvancedOpen(false);
    };

    function finish(connectionId?: string, preview?: OpenedFile) {
        if (webEdit && access && saved) {
            void client.invalidateQueries({ queryKey: ['connection-check', access.organizationId, access.userId, saved.dataset.connectionId] });
        }
        onSuccess?.(connectionId, preview);
        reset();
        onOpenChange(false);
    }

    const handleOpenChange = (nextOpen: boolean) => {
        if (!nextOpen && busy) return;
        if (!nextOpen && !busy) {
            reset();
        }
        onOpenChange(nextOpen);
    };

    useEffect(() => {
        if (!open || uploadEdit || !isEditMode || !connectionItem?.connection?.id) return;

        let cancelled = false;
        setLoadingDataset(true);
        setSaved(null);
        setInspectResult(null);
        const options = parseConnectionOptions(connectionItem.connection.options);
        const optionDatasetId = typeof options.datasetId === 'string' ? options.datasetId : undefined;

        getLocalFilesDataset({
            connectionId: connectionItem.connection.id,
            datasetId: optionDatasetId,
        })
            .then(async result => {
                if (cancelled) return;
                if (!isSuccess(result) || !result.data) {
                    throw new Error(result.message || 'Failed to load Open Files dataset');
                }
                // A retired mount must not prevent editing the saved dataset.
                setSaved(result.data);
                setFilePath(result.data.source.path);
                setDatasetName(result.data.dataset.name);
                if (!isDesktop) return;
                const inspectResult = await inspectLocalFiles({
                    source: {
                        backend: 'serverPath',
                        filePath: result.data.source.path,
                    },
                });
                if (cancelled) return;
                if (!isSuccess(inspectResult) || !inspectResult.data) {
                    throw new Error(inspectResult.message || 'Failed to inspect local file');
                }
                const { relations, selected } = matchSavedRelations(inspectResult.data.relations, result.data.relations);
                setInspectResult({ source: inspectResult.data.source, relations });
                setSelectedRelations(selected);
                setAdvancedOpen(false);
            })
            .catch((error: any) => {
                if (!cancelled) {
                    toast.error(error?.message ?? 'Failed to load Open Files dataset');
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoadingDataset(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [connectionItem?.connection?.id, connectionItem?.connection?.options, isDesktop, isEditMode, open, uploadEdit]);

    async function openExisting(path: string) {
        if (format && !matchesFormat(format, path)) throw new Error(t('Files.WrongFormat', { extensions: fileAccept(format) }));
        if (isEditMode || createAnother) return false;
        const results = await findFileConnections(path);
        if (results.length === 1) finish(results[0].id);
        else setMatches(results);
        return results.length > 0;
    }

    const handleInspect = async (nextFilePath?: string) => {
        const trimmedPath = (nextFilePath ?? filePath).trim();
        if (!trimmedPath) {
            toast.error('Enter a server-accessible file path.');
            return;
        }
        setFilePath(trimmedPath);
        setInspecting(true);
        try {
            if (await openExisting(trimmedPath)) return;
            const result = await inspectLocalFiles({
                source: {
                    backend: 'serverPath',
                    filePath: trimmedPath,
                },
            });
            if (!isSuccess(result) || !result.data) {
                throw new Error(result.message || 'Failed to inspect local file');
            }
            const { relations, selected } = matchSavedRelations(result.data.relations, isDesktop ? [] : (saved?.relations ?? []));
            setInspectResult({ source: result.data.source, relations });
            setDatasetName(current => current || defaultDatasetName(trimmedPath));
            setSelectedRelations(selected);
            setAdvancedOpen(false);
        } catch (error: any) {
            toast.error(error?.message ?? 'Failed to inspect local file');
        } finally {
            setInspecting(false);
        }
    };

    const handleChooseFile = async () => {
        try {
            const paths = format && window.electron?.selectLocalFiles ? await window.electron.selectLocalFiles(supportedExtensions) : null;
            if (paths && paths.length > 1) {
                setBatch([...new Set(paths)]);
                return;
            }
            const selectedPath = paths ? paths[0] : await window.electron?.selectLocalFile?.(format?.extensions);
            if (!selectedPath) {
                return;
            }
            setFilePath(selectedPath);
            setDatasetName(current => current || defaultDatasetName(selectedPath));
            setInspectResult(null);
            setSelectedRelations(new Set());
            setAdvancedOpen(false);
            await handleInspect(selectedPath);
        } catch (error: any) {
            toast.error(error?.message ?? 'Failed to choose local file');
        }
    };

    const updateRelation = (relationName: string, checked: boolean) => {
        setSelectedRelations(current => {
            const next = new Set(current);
            if (checked) {
                next.add(relationName);
            } else {
                next.delete(relationName);
            }
            return next;
        });
    };

    const updateRelationName = (relation: LocalFileRelationManifest, relationName: string) => {
        setInspectResult(
            current =>
                current && {
                    ...current,
                    relations: current.relations.map(item => (item === relation ? { ...item, relationName } : item)),
                },
        );
        setSelectedRelations(current => new Set([...current].map(name => (name === relation.relationName ? relationName : name))));
    };

    const handleSave = async () => {
        if (!canSave) return;
        setCreating(true);
        try {
            const trimmedPath = filePath.trim();
            if (await openExisting(trimmedPath)) return;
            const activeInspectResult =
                inspectResult?.source?.path === trimmedPath
                    ? inspectResult
                    : await inspectLocalFiles({
                          source: {
                              backend: 'serverPath',
                              filePath: trimmedPath,
                          },
                      }).then(result => {
                          if (!isSuccess(result) || !result.data) {
                              throw new Error(result.message || 'Failed to inspect local file');
                          }
                          return result.data;
                      });
            const activeRelations = activeInspectResult.relations;
            const activeSelectedRelations =
                inspectResult?.source?.path === trimmedPath
                    ? [...selectedRelations].flatMap(name => activeRelations.filter(relation => relation.relationName === name))
                    : activeRelations;
            if (activeSelectedRelations.length === 0) {
                throw new Error('No supported sheets or tables were found in this file.');
            }
            const payload = {
                name: datasetName.trim(),
                source: {
                    backend: 'serverPath' as const,
                    filePath: trimmedPath,
                },
                relations: activeSelectedRelations,
            };
            if (!isEditMode) {
                const preview = await createFileSource(payload, t('Files.Failed'));
                finish(preview.connectionId, preview);
                return;
            }
            if (!datasetId) return;
            const result = await updateLocalFiles(datasetId, payload);
            if (!isSuccess(result)) {
                throw new Error(result.message || `Failed to ${isEditMode ? 'update' : 'create'} Open Files dataset`);
            }
            toast.success(`Open Files dataset ${isEditMode ? 'updated' : 'created'}.`);
            finish();
        } catch (error: any) {
            toast.error(error?.message ?? `Failed to ${isEditMode ? 'update' : 'create'} Open Files dataset`);
        } finally {
            setCreating(false);
        }
    };

    if (format && batch.length) {
        return (
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5 [&>div:last-child]:mt-auto">
                <FileBatch files={batch} createAnother={createAnother} setSaving={setCreating} onClose={() => setBatch([])} onComplete={finish} onPartial={() => onSuccess?.()} />
            </div>
        );
    }

    const fields = (
        <>
            {allowUpload && canBind && (
                <Tabs value={sourceTab} onValueChange={setSourceTab}>
                    <TabsList className="w-full">
                        <TabsTrigger disabled={busy} value="upload">
                            {t('Files.Upload')}
                        </TabsTrigger>
                        <TabsTrigger disabled={busy} value="server">
                            {t('Files.Server')}
                        </TabsTrigger>
                    </TabsList>
                </Tabs>
            )}
            {showUpload ? (
                <FileUploadPanel
                    format={format}
                    key={connectionItem?.connection.id ?? 'new'}
                    connectionId={connectionItem?.connection.id}
                    existingName={connectionItem?.connection.name}
                    onClose={() => handleOpenChange(false)}
                    onSaved={opened => finish(opened?.connectionId, opened)}
                    onBatch={setBatch}
                    setSaving={setCreating}
                />
            ) : (
                <>
                    <div className="space-y-5">
                        <div className="space-y-2">
                            <Label htmlFor="local-files-dataset-name">Name</Label>
                            <Input id="local-files-dataset-name" disabled={!canBind || busy} value={datasetName} onChange={event => setDatasetName(event.target.value)} />
                        </div>

                        <div className="space-y-2">
                            <Label htmlFor="local-files-path">File Path</Label>
                            <div className="flex gap-2">
                                <Input
                                    id="local-files-path"
                                    disabled={!canBind || busy}
                                    placeholder={'/data/sales.' + (format?.extensions[0] ?? 'xlsx')}
                                    value={filePath}
                                    onChange={event => {
                                        setFilePath(event.target.value);
                                        setMatches([]);
                                        setInspectResult(null);
                                    }}
                                />
                                {canPickFile ? (
                                    <Button type="button" variant="outline" onClick={handleChooseFile} disabled={busy}>
                                        <FolderOpen className="h-4 w-4" />
                                        {format ? t('Files.ChooseMany') : 'Choose'}
                                    </Button>
                                ) : null}
                                {!isDesktop && canBind ? (
                                    <Button type="button" variant="secondary" onClick={() => handleInspect()} disabled={busy}>
                                        {inspecting ? <DelayedLoader variant="inline" className="h-4 w-4" /> : <FileSearch className="h-4 w-4" />}
                                        Preview
                                    </Button>
                                ) : null}
                            </div>
                        </div>

                        {format && canPickFile && <p className="text-sm text-muted-foreground">{t('Files.Mixed', { format: format.label })}</p>}
                        {!isEditMode && canBind && (
                            <>
                                {matches.length > 1 && (
                                    <div className="grid gap-1">
                                        <p className="text-sm text-muted-foreground">{t('Files.Matches')}</p>
                                        {matches.map(row => (
                                            <Button variant="outline" key={row.id} onClick={() => finish(row.id)}>
                                                {row.name}
                                            </Button>
                                        ))}
                                    </div>
                                )}
                                <Label className="flex items-center gap-2 text-sm font-normal">
                                    <Checkbox
                                        checked={createAnother}
                                        disabled={busy}
                                        onCheckedChange={value => {
                                            setCreateAnother(value === true);
                                            setMatches([]);
                                        }}
                                    />
                                    {t('Files.Another')}
                                </Label>
                            </>
                        )}

                        {webEdit && saved && (needsPreview || legacy) && (
                            <div className="space-y-2 rounded-md border p-3 text-sm">
                                {legacy && <p>{t('OpenFilesLegacyWarning')}</p>}
                                {canRefresh && unchanged && (
                                    <Button type="button" variant="secondary" disabled={busy} onClick={() => refresh.mutate(saved.dataset.id)}>
                                        {refresh.isPending && <DelayedLoader variant="inline" className="h-4 w-4" />}
                                        {t('OpenFilesRefresh')}
                                    </Button>
                                )}
                                {canBind && needsPreview && <p className="text-muted-foreground">{t('OpenFilesRebind')}</p>}
                                {!canBind && !canRefresh && <p className="text-muted-foreground">{t('OpenFilesAskOwner')}</p>}
                            </div>
                        )}

                        {loadingDataset ? (
                            <div className="text-muted-foreground flex items-center gap-2 text-sm">
                                <DelayedLoader variant="inline" className="h-4 w-4" />
                                Loading Open Files dataset
                            </div>
                        ) : null}

                        {inspectResult ? (
                            <>
                                <div className="space-y-3">
                                    <p className="text-sm font-medium">Found {relations.length.toLocaleString()} sheets in this file</p>
                                    <div className="space-y-2">
                                        {relations.map(relation => (
                                            <Label key={`${relation.sheetName ?? relation.duckdbPath}:sheet`} className="flex min-w-0 items-center gap-3 text-sm font-normal">
                                                <Checkbox
                                                    checked={selectedRelations.has(relation.relationName)}
                                                    onCheckedChange={checked => updateRelation(relation.relationName, checked === true)}
                                                />
                                                <span className="min-w-0 truncate">{relation.sheetName || relation.duckdbPath}</span>
                                            </Label>
                                        ))}
                                    </div>
                                </div>

                                <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-border rounded-md border">
                                    <CollapsibleTrigger asChild>
                                        <Button type="button" variant="ghost" className="group flex h-10 w-full justify-between px-3 text-sm font-medium">
                                            Advanced options
                                            <ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
                                        </Button>
                                    </CollapsibleTrigger>
                                    <CollapsibleContent className="space-y-4 border-t px-3 py-3">
                                        <div className="space-y-2">
                                            <p className="text-sm font-medium">Customize table names</p>
                                            <div className="space-y-2">
                                                {relations.map(relation => (
                                                    <div
                                                        key={`${relation.sheetName ?? relation.duckdbPath}:table-name`}
                                                        className="grid grid-cols-[minmax(0,1fr)_minmax(160px,220px)] items-center gap-3"
                                                    >
                                                        <Label className="text-muted-foreground min-w-0 truncate text-sm font-normal">
                                                            {relation.sheetName || relation.duckdbPath}
                                                        </Label>
                                                        <Input value={relation.relationName} onChange={event => updateRelationName(relation, event.target.value)} />
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    </CollapsibleContent>
                                </Collapsible>
                            </>
                        ) : null}
                    </div>

                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>
                            {t('Files.Cancel')}
                        </Button>
                        <Button type="button" onClick={handleSave} disabled={!canSave || busy || matches.length > 1}>
                            {creating ? <DelayedLoader variant="inline" className="h-4 w-4" /> : null}
                            {isEditMode ? 'Save Changes' : t('Files.Open')}
                        </Button>
                    </DialogFooter>
                </>
            )}
        </>
    );

    if (format) {
        return <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5 [&>div:last-child]:mt-auto">{fields}</div>;
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" onPointerDownOutside={event => event.preventDefault()}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Database className="h-5 w-5" />
                        {uploadEdit ? t('Files.Replace') : t('Empty.openFiles')}
                    </DialogTitle>
                </DialogHeader>

                {fields}
            </DialogContent>
        </Dialog>
    );
}
