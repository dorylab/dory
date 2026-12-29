'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, LockKeyhole, UnlockKeyhole } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import type { OpenedFile } from '@dory/shared/types/local-files';
import { dropUpload, inspectUpload, saveUpload, updateUploadLock, uploadPermissions } from '../api';

import { matchesFormat, fileAccept, type FileFormat } from './file-formats';

type Props = {
    format?: FileFormat;
    connectionId?: string;
    existingName?: string;
    onBatch: (files: File[]) => void;
    onClose: () => void;
    onSaved: (preview?: OpenedFile) => void;
    setSaving: (saving: boolean) => void;
};

export function FileUploadPanel({ format, connectionId, existingName, onBatch, onClose, onSaved, setSaving }: Props) {
    const t = useTranslations('Connections.Files');
    const client = useQueryClient();
    const [name, setName] = useState(existingName ?? '');
    const [excelHeader, setExcelHeader] = useState<boolean>();
    const [tableNames, setTableNames] = useState<string[]>([]);
    const [selected, setSelected] = useState<number[]>([]);
    const [dragging, setDragging] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const controller = useRef<AbortController | null>(null);
    const pending = useRef<string | null>(null);
    const queryKey = ['upload-permissions', connectionId];
    const access = useQuery({ queryKey, enabled: Boolean(connectionId), queryFn: () => uploadPermissions(connectionId!), retry: false, gcTime: 0 });
    const lock = useMutation({
        mutationFn: updateUploadLock,
        onSuccess: state => client.setQueryData(queryKey, state),
        onError: () => void access.refetch(),
    });
    const inspect = useMutation({
        mutationFn: async (file: File) => {
            if (format && !matchesFormat(format, file.name)) throw new Error(t('WrongFormat', { extensions: fileAccept(format) }));
            controller.current = new AbortController();
            return inspectUpload(file, controller.current.signal, connectionId);
        },
        onSuccess: preview => {
            if (controller.current?.signal.aborted) {
                void dropUpload(preview.uploadId).catch(() => undefined);
                return;
            }
            pending.current = preview.uploadId;
            setExcelHeader(preview.excelHeader);
            setTableNames(preview.tables.map(row => row.relationName));
            setSelected(preview.tables.flatMap((row, index) => (row.required || !connectionId ? [index] : [])));
            if (!connectionId) setName(preview.fileName.replace(/\.[^.]+$/, '').slice(0, 128));
        },
    });
    const save = useMutation({
        mutationFn: saveUpload,
        onSuccess: result => {
            toast.success(t('Saved'));
            void client.invalidateQueries({ queryKey: ['table-preview'] });
            void client.invalidateQueries({ queryKey: ['tables'] });
            onSaved(connectionId ? undefined : result);
        },
        onError: () => {
            inspect.reset();
            setSelected([]);
        },
        onSettled: () => setSaving(false),
    });
    function discard() {
        controller.current?.abort();
        if (pending.current) void dropUpload(pending.current).catch(() => undefined);
        pending.current = null;
    }
    useEffect(() => discard, []);
    const preview = inspect.data;
    const permissions = access.data;
    const canSelect = !connectionId || permissions?.canReplace;
    const busy = inspect.isPending || save.isPending || lock.isPending;
    const selection = selected.map(index => ({ index, name: tableNames[index].trim() }));
    const valid = selection.length > 0 && selection.every(item => item.name) && new Set(selection.map(item => item.name)).size === selection.length;
    function choose(files: FileList | null) {
        const file = files?.[0];
        if (!file || !canSelect || busy) return;
        if (files && files.length > 1) {
            if (connectionId) {
                toast.error(t('SingleReplace'));
                return;
            }
            discard();
            onBatch(Array.from(files));
            return;
        }
        discard();
        save.reset();
        setSelected([]);
        inspect.mutate(file);
    }
    const error = save.error ?? inspect.error ?? lock.error;
    return (
        <>
            {connectionId && access.isLoading && <DelayedLoader variant="inline" />}
            {permissions?.canManage && connectionId && (
                <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                    <span>{permissions.locked ? t('Locked') : t('Unlocked')}</span>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                            discard();
                            inspect.reset();
                            setSelected([]);
                            lock.mutate({ connectionId, generation: permissions.generation, locked: !permissions.locked });
                        }}
                    >
                        {permissions.locked ? <UnlockKeyhole /> : <LockKeyhole />}
                        {permissions.locked ? t('Unlock') : t('Lock')}
                    </Button>
                </div>
            )}
            {connectionId && (access.isError || (permissions && !permissions.canReplace && !permissions.canManage)) && (
                <p className="text-sm text-muted-foreground">{t('CannotReplace')}</p>
            )}
            {canSelect && (
                <div className="space-y-4">
                    <input
                        type="file"
                        multiple={!connectionId}
                        hidden
                        ref={input}
                        accept={fileAccept()}
                        onChange={event => {
                            choose(event.target.files);
                            event.target.value = '';
                        }}
                    />
                    <button
                        type="button"
                        disabled={busy}
                        data-dragging={dragging}
                        onClick={() => input.current?.click()}
                        onDragOver={event => {
                            event.preventDefault();
                            setDragging(true);
                        }}
                        onDragLeave={() => setDragging(false)}
                        onDrop={event => {
                            event.preventDefault();
                            setDragging(false);
                            choose(event.dataTransfer.files);
                        }}
                        className="flex w-full min-w-0 flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 data-[dragging=true]:bg-accent"
                    >
                        {inspect.isPending ? <DelayedLoader variant="inline" /> : <FileUp className="size-5 text-muted-foreground" />}
                        <span className="max-w-full truncate font-medium">
                            {inspect.isPending ? t('Inspecting') : (preview?.fileName ?? (connectionId ? t('Choose') : t('DropMany')))}
                        </span>
                        <span className="text-xs text-muted-foreground">
                            {preview ? t('Change') : format ? t('Mixed', { format: format.label }) : 'CSV · TSV · Excel · JSON · Parquet'}
                        </span>
                    </button>
                    <p className="text-muted-foreground text-sm">{connectionId ? t('ReplaceHint') : t('ShareHint')}</p>
                    {preview && preview.addedColumns.length > 0 && (
                        <p className="max-h-20 overflow-auto break-words text-sm" role="status">
                            {t('AddedColumns', { columns: preview.addedColumns.join(', ') })}
                        </p>
                    )}
                    {preview && (
                        <>
                            <Label className="grid gap-2">
                                {t('Name')}
                                <Input value={name} maxLength={128} disabled={busy || Boolean(connectionId)} onChange={event => setName(event.target.value)} />
                            </Label>
                            {excelHeader !== undefined && (
                                <Label className="flex items-center gap-2 text-sm font-normal">
                                    <Checkbox checked={excelHeader} disabled={busy || Boolean(connectionId)} onCheckedChange={value => setExcelHeader(value === true)} />
                                    {t('ExcelHeader')}
                                </Label>
                            )}
                            <div className="space-y-2">
                                <p className="text-sm font-medium">{t('Tables')}</p>
                                <div className="max-h-52 space-y-2 overflow-auto">
                                    {preview.tables.map((row, index) => {
                                        const checked = selected.includes(index);
                                        return (
                                            <div key={index} className="grid grid-cols-2 items-center gap-3">
                                                <Label className="flex min-w-0 gap-2">
                                                    <Checkbox
                                                        checked={checked}
                                                        disabled={row.required || busy}
                                                        onCheckedChange={next => setSelected(current => (next === true ? [...current, index] : current.filter(i => i !== index)))}
                                                    />
                                                    <span className="truncate">{row.sheetName || preview.fileName}</span>
                                                </Label>
                                                <Input
                                                    aria-label={t('TableName')}
                                                    maxLength={128}
                                                    value={tableNames[index] ?? ''}
                                                    disabled={busy || row.required || !checked}
                                                    onChange={event => {
                                                        const next = event.target.value;
                                                        setTableNames(current => current.map((name, i) => (i === index ? next : name)));
                                                    }}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </>
                    )}
                </div>
            )}
            {error && (
                <p className="break-words text-sm text-destructive" role="alert">
                    {error.message}
                </p>
            )}
            <DialogFooter>
                <Button variant="outline" onClick={onClose} disabled={save.isPending}>
                    {t('Cancel')}
                </Button>
                {canSelect && (
                    <Button
                        disabled={!preview || !name.trim() || !valid || busy}
                        onClick={() => {
                            if (!preview || !pending.current) return;
                            pending.current = null;
                            setSaving(true);
                            save.mutate({ uploadId: preview.uploadId, name, selection, excelHeader });
                        }}
                    >
                        {save.isPending && <DelayedLoader variant="inline" />}
                        {connectionId ? t('Replace') : t('Open')}
                    </Button>
                )}
            </DialogFooter>
        </>
    );
}
