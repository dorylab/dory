'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useOrganizationId, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';

export function SaveResultDefinition({ artifactId, connectionId }: { artifactId: string; connectionId: string }) {
    const organizationId = useOrganizationId();
    const role = useOrganizationPermissions();
    const t = useTranslations('Knowledge.Structure');
    const label = useTranslations('KnowledgeProposal');
    const client = useQueryClient();
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState('');
    const [name, setName] = useState('');
    const [body, setBody] = useState('');
    const targets = useQuery({
        queryKey: ['knowledge-models', organizationId, 'definition', connectionId, artifactId],
        enabled: open,
        queryFn: ({ signal }) =>
            executeActionClient<{ models: { id: string; name: string }[] }>('knowledge.resultTargets', { connectionId, artifactId }, { organizationId, signal }),
    });
    const models = targets.data?.models ?? [];
    const knowledgeModelId = selected || (models.length === 1 ? models[0].id : '');
    const save = useMutation({
        mutationFn: () =>
            executeActionClient(
                'knowledge.saveResultDefinition',
                { knowledgeModelId, artifactId, connectionId, fileName: /\.(md|markdown)$/i.test(name.trim()) ? name.trim() : name.trim() + '.md', contentText: body },
                { organizationId },
            ),
        onSuccess: () => {
            void client.invalidateQueries({ queryKey: ['knowledge-model', knowledgeModelId] });
            void client.invalidateQueries({ queryKey: ['knowledge-models', organizationId] });
            void client.invalidateQueries({ queryKey: ['knowledge-directory-search', organizationId] });
            toast.success(t('Saved'));
            setOpen(false);
            setName('');
            setBody('');
        },
    });
    if (!role?.knowledge?.write || !role.artifact?.read || !role.work?.read || !role.data.read || !role.connection.read || !role.knowledge.read) return null;
    return (
        <>
            <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
                <BookOpen className="size-4" />
                {t('SaveDefinition')}
            </Button>
            <Dialog
                open={open}
                onOpenChange={value => {
                    if (!save.isPending) {
                        setOpen(value);
                        save.reset();
                    }
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t('SaveDefinition')}</DialogTitle>
                        <DialogDescription>{t('DefinitionHint')}</DialogDescription>
                    </DialogHeader>
                    {targets.isError ? (
                        <p role="alert">{label('unavailable')}</p>
                    ) : targets.isSuccess && !models.length ? (
                        <p>{label('noTarget')}</p>
                    ) : (
                        <>
                            <Select value={knowledgeModelId} onValueChange={value => value !== null && setSelected(value)}>
                                <SelectTrigger aria-label={label('target')}>
                                    <SelectValue placeholder={label('choose')} />
                                </SelectTrigger>
                                <SelectContent>
                                    {models.map(m => (
                                        <SelectItem key={m.id} value={m.id}>
                                            {m.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <Input aria-label={label('file')} placeholder={label('file')} value={name} onChange={e => setName(e.target.value)} />
                            <Textarea className="min-h-40" aria-label={label('body')} placeholder={label('body')} value={body} onChange={e => setBody(e.target.value)} />
                        </>
                    )}
                    {save.isError && (
                        <p className="text-destructive" role="alert">
                            {label('saveFailed')}
                        </p>
                    )}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setOpen(false)} disabled={save.isPending}>
                            {label('cancel')}
                        </Button>
                        <Button
                            disabled={!knowledgeModelId || !models.some(m => m.id === knowledgeModelId) || !body.trim() || !name.trim() || save.isPending}
                            onClick={() => save.mutate()}
                        >
                            {label('confirmNew')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
