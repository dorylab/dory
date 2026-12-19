'use client';

import { useState } from 'react';
import type { WorkProject, WorkProjectDraft } from '@dory/shared/types/work-project';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Brain, Layers, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { authFetch } from '@/lib/client/auth-fetch';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { AgentScopePicker, useAgentDatabases, type AgentConnection, type AgentKnowledge } from './agent-scope-picker';

export type ProjectAction = { action: 'create'; project?: undefined } | { action: 'edit' | 'delete'; project: WorkProject };

export function WorkProjectDialog({
    target,
    organization,
    connections,
    models,
    disabled,
    discardsDraft,
    onClose,
    onSuccess,
}: {
    target: ProjectAction;
    organization: string;
    connections: AgentConnection[];
    models: AgentKnowledge[];
    disabled: boolean;
    discardsDraft: boolean;
    onClose: () => void;
    onSuccess: (project: WorkProject | null) => void;
}) {
    const { project, action } = target;
    const deleting = action === 'delete';
    const t = useTranslations('WorkDocuments.Projects');
    const w = useTranslations('WorkDocuments.Works');
    const client = useQueryClient();
    const [name, setName] = useState(project?.name ?? '');
    const [instructions, setInstructions] = useState(project?.instructions ?? '');
    const [scope, setScope] = useState<AnalysisScope>({
        connectionMode: project?.connectionIds.length ? 'manual' : 'none',
        connectionIds: project?.connectionIds ?? [],
        databasesByConnection: project?.databasesByConnection ?? {},
        knowledgeMode: project?.knowledgeModelIds.length ? 'manual' : 'none',
        knowledgeModelIds: project?.knowledgeModelIds ?? [],
    });
    const databases = useAgentDatabases(organization, deleting ? [] : connections, scope);
    const knowledgeIds = scope.knowledgeModelIds ?? [];
    const hasResources = Boolean(scope.connectionIds.length || knowledgeIds.length);
    const valid = databases.ready && knowledgeIds.every(id => models.some(model => model.id === id));
    const mutation = useMutation({
        mutationFn: async (): Promise<WorkProject | null> => {
            const draft: WorkProjectDraft = {
                name: name.trim(),
                instructions: instructions.trim(),
                connectionIds: scope.connectionIds,
                databasesByConnection: Object.fromEntries(
                    scope.connectionIds.flatMap(id => {
                        const selected = getAnalysisDatabases(scope, id);
                        return selected ? [[id, selected]] : [];
                    }),
                ),
                knowledgeModelIds: knowledgeIds,
            };
            const url = project ? `/api/work-projects/${encodeURIComponent(project.id)}` : '/api/work-projects';
            const response = await authFetch(
                url,
                deleting
                    ? { method: 'DELETE' }
                    : {
                          method: project ? 'PATCH' : 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ ...draft, revision: project?.revision }),
                      },
            );
            if (!response.ok) {
                if (response.status === 409) void client.invalidateQueries({ queryKey: ['data-agent', organization] });
                const error = await response.json();
                throw new Error(error.error ?? error.message ?? t('Error'));
            }
            return deleting ? null : (await response.json()).project;
        },
        onSuccess: async result => {
            await client.invalidateQueries({ queryKey: ['data-agent', organization] });
            onSuccess(result);
        },
    });
    const locked = disabled || mutation.isPending;
    const title = t(deleting ? 'Delete' : project ? 'Edit' : 'Create');
    const resources = [
        ...scope.connectionIds.map(id => {
            const connection = connections.find(item => item.id === id);
            const selected = getAnalysisDatabases(scope, id);
            return {
                key: `source-${id}`,
                Icon: Layers,
                label: [connection?.name ?? id, selected?.join(', ')].filter(Boolean).join(' · '),
                missing: !connection,
                remove: () => {
                    const connectionIds = scope.connectionIds.filter(value => value !== id);
                    const databasesByConnection = { ...scope.databasesByConnection };
                    delete databasesByConnection[id];
                    setScope({ ...scope, connectionIds, connectionMode: connectionIds.length ? 'manual' : 'none', databasesByConnection });
                },
            };
        }),
        ...knowledgeIds.map(id => {
            const model = models.find(item => item.id === id);
            return {
                key: `model-${id}`,
                Icon: Brain,
                label: model?.name ?? id,
                missing: !model,
                remove: () => {
                    const knowledgeModelIds = knowledgeIds.filter(value => value !== id);
                    setScope({ ...scope, knowledgeModelIds, knowledgeMode: knowledgeModelIds.length ? 'manual' : 'none' });
                },
            };
        }),
    ];
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && !mutation.isPending) onClose();
            }}
        >
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription className="break-words">{deleting ? t('DeleteDescription', { name }) : t('Description')}</DialogDescription>
                    {deleting && discardsDraft && <p className="text-sm text-destructive">{t('DiscardDraft')}</p>}
                </DialogHeader>
                {!deleting && (
                    <>
                        <label className="grid min-w-0 gap-2 text-sm font-medium">
                            {t('Name')}
                            <Input autoFocus maxLength={120} value={name} onChange={event => setName(event.target.value)} disabled={locked} />
                        </label>
                        <div className="grid min-w-0 gap-2">
                            <p className="text-sm font-medium">{t('Resources')}</p>
                            <AgentScopePicker editingProject connections={connections} models={models} scope={scope} databases={databases} onChange={setScope} disabled={locked} />
                            {hasResources ? (
                                <div className="flex max-h-36 flex-wrap gap-1 overflow-auto">
                                    {resources.map(({ key, label, Icon, missing, remove }) => (
                                        <span
                                            key={key}
                                            className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md bg-muted py-1 pr-1 pl-2 text-xs ${missing ? 'text-destructive' : ''}`}
                                        >
                                            <Icon className="size-3.5 shrink-0" />
                                            <span className="truncate" title={label}>
                                                {label}
                                            </span>
                                            <Button size="icon-xs" variant="ghost" disabled={locked} aria-label={t('Remove', { name: label })} onClick={remove}>
                                                <X className="size-3.5" />
                                            </Button>
                                        </span>
                                    ))}
                                </div>
                            ) : (
                                <p className="text-xs text-muted-foreground">{t('Required')}</p>
                            )}
                            {!valid && !databases.checking && (
                                <p role="status" className="text-xs text-destructive">
                                    {t('CheckResources')}
                                </p>
                            )}
                        </div>
                        <label className="grid min-w-0 gap-2 text-sm font-medium">
                            {t('Instructions')}
                            <Textarea
                                className="max-h-52 min-h-24 font-normal"
                                placeholder={t('InstructionsHint')}
                                maxLength={8000}
                                value={instructions}
                                onChange={event => setInstructions(event.target.value)}
                                disabled={locked}
                            />
                        </label>
                    </>
                )}
                {mutation.error && (
                    <p role="alert" className="text-sm text-destructive">
                        {mutation.error.message}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="outline" disabled={mutation.isPending} onClick={onClose}>
                        {w('Cancel')}
                    </Button>
                    <Button
                        variant={deleting ? 'destructive' : 'default'}
                        disabled={locked || (!deleting && (!name.trim() || !hasResources || !valid))}
                        onClick={() => mutation.mutate()}
                    >
                        {action === 'edit' ? w('Save') : title}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
