import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { z } from 'zod';
import { authFetch } from '@/lib/client/auth-fetch';
import { workspaceConnectionSchema } from '@/lib/connection/workspace-import';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';

const workspace = z.object({ version: z.literal(1), connections: z.array(z.unknown()).min(1) });
const result = z.object({ code: z.literal(0), data: z.object({ connections: z.object({ created: z.number() }) }) });

async function readConnections(file: File) {
    const data = workspace.parse(JSON.parse(await file.text()));
    const connections = data.connections.flatMap(row => {
        const parsed = workspaceConnectionSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
    });
    return { connections, skipped: data.connections.length - connections.length };
}

export function ImportFileDialog({ onClose }: { onClose: () => void }) {
    const t = useTranslations('Connections.Import');
    const client = useQueryClient();
    const input = useRef<HTMLInputElement>(null);
    const [excluded, setExcluded] = useState<number[]>([]);
    const file = useMutation({ mutationFn: readConnections, gcTime: 0, retry: false });
    const selected = file.data?.connections.filter((_, index) => !excluded.includes(index)) ?? [];
    const save = useMutation({
        gcTime: 0,
        retry: false,
        mutationFn: async () => {
            const response = await authFetch('/api/workspace/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ version: 1, connections: selected }),
            });
            if (!response.ok) throw new Error('Import failed');
            return result.parse(await response.json()).data.connections.created;
        },
        onSuccess: count => {
            toast.success(t('createdCount', { count }));
            onClose();
        },
        onSettled: () => client.invalidateQueries({ queryKey: ['connections'] }),
    });
    const busy = file.isPending || save.isPending;
    return (
        <Dialog
            open
            onOpenChange={next => {
                if (!next && !save.isPending) onClose();
            }}
        >
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t('connections')}</DialogTitle>
                    <DialogDescription>{t('fileHint')}</DialogDescription>
                </DialogHeader>
                <Button type="button" variant="outline" className="min-w-0 justify-start" disabled={busy} onClick={() => input.current?.click()}>
                    <FileUp />
                    <span className="truncate">{file.variables?.name ?? t('chooseJson')}</span>
                </Button>
                <input
                    ref={input}
                    hidden
                    type="file"
                    accept=".json,application/json"
                    aria-label={t('connections')}
                    disabled={busy}
                    onChange={event => {
                        const next = event.target.files?.[0];
                        if (!next) return;
                        event.target.value = '';
                        setExcluded([]);
                        save.reset();
                        file.mutate(next);
                    }}
                />
                {file.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {t('invalidExport')}
                    </p>
                )}
                {file.data && file.data.skipped > 0 && (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t('skippedRows', { count: file.data.skipped })}
                    </p>
                )}
                {file.data && file.data.connections.length > 0 && (
                    <div className="max-h-[40dvh] divide-y overflow-y-auto rounded-lg border">
                        {file.data.connections.map(({ connection }, index) => (
                            <label key={index} className="flex items-center gap-3 p-3 text-sm">
                                <Checkbox
                                    disabled={busy}
                                    checked={!excluded.includes(index)}
                                    onCheckedChange={checked => setExcluded(prev => (checked ? prev.filter(i => i !== index) : [...prev, index]))}
                                />
                                <span className="min-w-0 break-all">{connection.name}</span>
                                <span className="ml-auto truncate text-xs text-muted-foreground">
                                    {connection.type} · {connection.host}
                                </span>
                            </label>
                        ))}
                    </div>
                )}
                {save.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {t('error')}
                    </p>
                )}
                <DialogFooter>
                    <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
                        {t('cancel')}
                    </Button>
                    <Button type="button" disabled={busy || !selected.length} onClick={() => save.mutate()}>
                        {selected.length ? t('commit', { count: selected.length }) : t('menu')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
