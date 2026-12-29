'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Check, Loader2 } from 'lucide-react';
import type { OpenedFile } from '@dory/shared/types/local-files';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Label } from '@/registry/new-york-v4/ui/label';
import { normalizeIdentifier, uniqueName } from '@dory/shared/utils/file-tables';
import { Input } from '@/registry/new-york-v4/ui/input';
import { isSuccess } from '@/lib/result';
import { createLocalFiles, dropUpload, findFileConnections, inspectLocalFiles, inspectUpload, saveUpload, saveUploadGroup } from '../api';
import { fileAccept, matchesFormat, fileFormats } from './file-formats';

type Props = {
    files: File[] | string[];
    createAnother: boolean;
    setSaving: (saving: boolean) => void;
    onClose: () => void;
    onComplete: (id?: string, preview?: OpenedFile) => void;
    onPartial: () => void;
};

export async function createFileSource(payload: Parameters<typeof createLocalFiles>[0], fallback: string): Promise<OpenedFile> {
    const result = await createLocalFiles(payload);
    const created = result.data;
    if (!isSuccess(result) || !created?.relations.length) throw new Error(result.message || fallback);
    const { connectionId, schemaName } = created.dataset;
    const label = created.relations[0].relationName;
    return { connectionId, tableName: schemaName + '.' + label, label };
}

export function FileBatch({ files, createAnother, setSaving, onClose, onComplete, onPartial }: Props) {
    const t = useTranslations('Connections.Files');
    const [separate, setSeparate] = useState(false);
    const [groupName, setGroupName] = useState(t('GroupName'));
    const [rows, setRows] = useState(() => {
        const used = new Set<string>();
        return files.map(file => {
            const label = typeof file === 'string' ? file.split(/[\\/]/).pop() || file : file.name;
            const name = label.replace(/\.[^.]+$/, '').slice(0, 128);
            return { file, label, name, tableName: uniqueName(normalizeIdentifier(name, 'data').slice(0, 120), used), error: '', done: false };
        });
    });
    const field = separate ? 'name' : 'tableName';
    const normalized = rows.map(row => normalizeIdentifier(row.tableName, 'data'));
    const duplicate = !separate && new Set(normalized).size !== rows.length;
    const supported = (label: string) => fileFormats.some(format => matchesFormat(format, label));
    const [active, setActive] = useState(-1);
    const controller = useRef<AbortController | null>(null);
    useEffect(() => () => controller.current?.abort(), []);

    async function openOne(file: File | string, name: string, signal: AbortSignal) {
        if (!supported(typeof file === 'string' ? file : file.name)) throw new Error(t('WrongFormat', { extensions: fileAccept() }));
        if (typeof file === 'string') {
            const matches = createAnother ? [] : await findFileConnections(file);
            if (matches.length > 1) throw new Error(t('MultipleMatches'));
            if (matches.length) return { id: matches[0].id };
            const source = { backend: 'serverPath' as const, filePath: file };
            const result = await inspectLocalFiles({ source });
            if (!isSuccess(result) || !result.data?.relations.length) throw new Error(result.message || t('Failed'));
            signal.throwIfAborted();
            const preview = await createFileSource({ name, source, relations: result.data.relations }, t('Failed'));
            return { id: preview.connectionId, preview };
        }
        const upload = await inspectUpload(file, signal);
        try {
            signal.throwIfAborted();
            const selection = upload.tables.map((row, index) => ({ index, name: row.relationName }));
            const preview = await saveUpload({ uploadId: upload.uploadId, name, selection, excelHeader: upload.excelHeader });
            return { id: preview.connectionId, preview };
        } catch (error) {
            await dropUpload(upload.uploadId).catch(() => undefined);
            throw error;
        }
    }

    async function openGroup(signal: AbortSignal) {
        const name = groupName.trim();
        const uploads: { uploadId: string; tableName: string }[] = [];
        const paths: { filePath: string; tableName: string }[] = [];
        try {
            for (const [index, { file, tableName, label }] of rows.entries()) {
                signal.throwIfAborted();
                setActive(index);
                if (!supported(label)) throw new Error(label + ' · ' + t('WrongFormat', { extensions: fileAccept() }));
                if (typeof file === 'string') paths.push({ filePath: file, tableName });
                else {
                    const { uploadId } = await inspectUpload(file, signal).catch(error => {
                        throw new Error(label + ' · ' + (error instanceof Error ? error.message : t('Failed')));
                    });
                    uploads.push({ uploadId, tableName });
                }
            }
            signal.throwIfAborted();
            const preview = paths.length ? await createFileSource({ name, files: paths }, t('Failed')) : await saveUploadGroup(name, uploads);
            if (!signal.aborted) onComplete(preview.connectionId, preview);
        } catch (error) {
            for (const { uploadId } of uploads) await dropUpload(uploadId).catch(() => undefined);
            throw error;
        }
    }

    const batch = useMutation({
        retry: false,
        mutationFn: async () => {
            controller.current = new AbortController();
            const { signal } = controller.current;
            if (!separate) return openGroup(signal);
            let first: { id: string; preview?: OpenedFile } | undefined;
            let failed = false;
            // Keep at most one staged upload per batch and never replay a completed save.
            for (const [index, row] of rows.entries()) {
                if (signal.aborted) return;
                setActive(index);
                try {
                    const opened = await openOne(row.file, row.name.trim(), signal);
                    first ??= opened;
                    setRows(current => current.map((item, i) => (i === index ? { ...item, done: true } : item)));
                } catch (error) {
                    failed = true;
                    setRows(current => current.map((item, i) => (i === index ? { ...item, error: error instanceof Error ? error.message : t('Failed') } : item)));
                }
            }
            if (signal.aborted) return;
            if (first && !failed) onComplete(first.id, first.preview);
            else if (first) onPartial();
        },
        onSettled: () => {
            setActive(-1);
            setSaving(false);
        },
    });
    const started = batch.isPending || batch.isSuccess;
    const hasWorkbook = rows.some(row => /\.xls[xm]$/i.test(row.label));
    return (
        <>
            <div className="space-y-3">
                <Label className="flex items-center gap-2">
                    <Checkbox
                        checked={separate}
                        disabled={started}
                        onCheckedChange={value => {
                            batch.reset();
                            setSeparate(value === true);
                        }}
                    />
                    {t('Separate')}
                </Label>
                {!separate && (
                    <Label className="grid gap-2">
                        {t('Name')}
                        <Input disabled={started} maxLength={128} value={groupName} onChange={event => setGroupName(event.target.value)} />
                    </Label>
                )}
                <p className="text-sm">{t(separate ? 'BatchHint' : 'GroupHint', { count: rows.length })}</p>
                {hasWorkbook && <p className="text-sm text-muted-foreground">{t('BatchExcel')}</p>}
                {hasWorkbook && !separate && <p className="text-sm text-muted-foreground">{t('SheetPrefix')}</p>}
                {typeof files[0] !== 'string' && <p className="text-sm text-muted-foreground">{t('ShareHint')}</p>}
                {rows.map(({ file, label, name, tableName, done, error }, index) => (
                    <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_1.25rem] items-center gap-2">
                        <span className="truncate text-sm" title={typeof file === 'string' ? file : label}>
                            {label}
                        </span>
                        <Input
                            aria-label={t(separate ? 'Name' : 'TableName') + ' · ' + label}
                            value={separate ? name : tableName}
                            disabled={started}
                            maxLength={128}
                            onChange={event => {
                                const value = event.target.value;
                                setRows(current => current.map((item, i) => (i === index ? { ...item, [field]: value } : item)));
                            }}
                        />
                        {done ? <Check className="size-4" aria-label={t('Saved')} /> : active === index && <Loader2 className="size-4 animate-spin" />}
                        {error && (
                            <p role="alert" className="col-span-full break-words text-sm text-destructive">
                                {error}
                            </p>
                        )}
                    </div>
                ))}
            </div>
            {(duplicate || batch.error) && (
                <p role="alert" className="text-sm text-destructive">
                    {duplicate ? t('DuplicateTables') : batch.error?.message}
                </p>
            )}
            <DialogFooter>
                <Button variant="outline" disabled={batch.isPending} onClick={onClose}>
                    {started ? t('Done') : t('Cancel')}
                </Button>
                {!started && (
                    <Button
                        disabled={duplicate || (!separate && !groupName.trim()) || rows.some(row => !row[field].trim())}
                        onClick={() => {
                            setSaving(true);
                            batch.mutate();
                        }}
                    >
                        {t('Open')}
                    </Button>
                )}
            </DialogFooter>
        </>
    );
}
