'use client';

import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { executeActionClient } from '@/lib/actions/client';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import type { KnowledgeConnectorView } from './linear-connector-dialog';
import { SourceLogo } from './source-logo';
import { useConnectorError } from './use-connector-error';

type Credential = { id: string; workspaceName: string; status: 'active' | 'invalid'; version: number };
type PageList = { nodes: { id: string; name: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Props = {
    organization: string;
    knowledgeModelId: string;
    connector?: Extract<KnowledgeConnectorView, { provider: 'notion' }>;
    onClose: () => void;
    onConnected: () => void;
};

export function NotionConnectorDialog({ organization, knowledgeModelId, connector, onClose, onConnected }: Props) {
    const t = useTranslations('Knowledge.KnowledgeSources');
    const errorText = useConnectorError();
    const client = useQueryClient();
    const [chosen, setChosen] = useState(connector?.notionCredentialId);
    const [changing, setChanging] = useState(false);
    const [token, setToken] = useState('');
    const [search, setSearch] = useState('');
    const [searchText, setSearchText] = useState('');
    const [selection, setSelection] = useState<Record<string, string>>(() => Object.fromEntries((connector?.notionPageIds ?? []).map(id => [id, ''])));
    const [confirmed, setConfirmed] = useState(false);
    const setupKey = ['notion-setup', organization, knowledgeModelId];
    const options = { organizationId: organization };
    const setup = useQuery({
        queryKey: setupKey,
        queryFn: ({ signal }) =>
            executeActionClient<{ configured: boolean; credentials: Credential[] }>('knowledge.getNotionConnectorSetup', { knowledgeModelId }, { ...options, signal }),
    });
    const credentials = setup.data?.credentials ?? [];
    const credentialId = chosen ?? credentials[0]?.id ?? 'new';
    const credential = credentials.find(c => c.id === credentialId);
    const editingToken = changing || credential?.status !== 'active';
    const scope = { knowledgeModelId, credentialId, credentialVersion: credential?.version };
    const pages = useInfiniteQuery({
        queryKey: ['notion-pages', organization, scope, search],
        enabled: Boolean(setup.data?.configured && !editingToken),
        initialPageParam: undefined as string | undefined,
        queryFn: ({ pageParam, signal }) => executeActionClient<PageList>('knowledge.listNotionPages', { ...scope, search, after: pageParam }, { ...options, signal }),
        getNextPageParam: page => (page.pageInfo.hasNextPage ? (page.pageInfo.endCursor ?? undefined) : undefined),
        retry: false,
        gcTime: 0,
    });
    const saveToken = useMutation({
        gcTime: 0,
        mutationFn: () =>
            executeActionClient<Credential>(
                'knowledge.saveNotionToken',
                {
                    knowledgeModelId,
                    token,
                    replacement: credential && { id: credential.id, version: credential.version },
                },
                options,
            ),
        onSuccess: async saved => {
            setToken('');
            setConfirmed(false);
            setChosen(saved.id);
            setChanging(false);
            await Promise.all([
                client.invalidateQueries({ queryKey: setupKey }),
                client.invalidateQueries({ queryKey: ['knowledge-model', knowledgeModelId, 'knowledge-connectors'] }),
            ]);
            // Replacing a shared token advances the selection revision and queues a fresh sync.
            if (connector) onConnected();
        },
    });
    const pageIds = Object.keys(selection);
    const save = useMutation({
        mutationFn: () =>
            executeActionClient(
                'knowledge.saveNotionSelection',
                {
                    ...scope,
                    pageIds,
                    sharingConfirmed: confirmed,
                    editing: connector && { id: connector.id, revision: connector.configRevision },
                },
                options,
            ),
        onSuccess: () => {
            toast.success(t('ConnectorSyncQueued'));
            onConnected();
        },
    });
    const busy = saveToken.isPending || save.isPending;
    const nodes = new Map(pages.data?.pages.flatMap(page => page.nodes).map(node => [node.id, node.name]));
    function toggle(id: string) {
        const next = { ...selection };
        if (id in next) delete next[id];
        else next[id] = nodes.get(id) ?? '';
        setSelection(next);
        setConfirmed(false);
        save.reset();
    }
    function close() {
        if (busy) return;
        setToken('');
        onClose();
    }
    const error = setup.error ?? saveToken.error ?? save.error ?? (!editingToken ? pages.error : null);
    return (
        <Dialog open onOpenChange={open => !open && close()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <SourceLogo provider="notion" className="size-5" />
                        {t('NotionTitle')}
                    </DialogTitle>
                    <DialogDescription>{t('NotionDescription')}</DialogDescription>
                </DialogHeader>
                {setup.isPending && <DelayedLoader label={t('Loading')} />}
                {setup.data && !setup.data.configured && <p className="text-sm text-muted-foreground">{t('NotionNotConfigured')}</p>}
                {setup.data?.configured && (
                    <>
                        {credentials.length > 0 && (
                            <div className="flex items-center gap-2">
                                {connector ? (
                                    <span className="min-w-0 flex-1 truncate font-medium">{credential?.workspaceName ?? connector.displayName}</span>
                                ) : (
                                    <Select
                                        value={credentialId}
                                        disabled={busy}
                                        onValueChange={id => {
                                            if (id === null) return;
                                            setChosen(id);
                                            setSelection({});
                                            setConfirmed(false);
                                            setChanging(false);
                                            setToken('');
                                            setSearch('');
                                            setSearchText('');
                                            saveToken.reset();
                                            save.reset();
                                        }}
                                    >
                                        <SelectTrigger className="min-w-0 flex-1" aria-label={t('NotionWorkspace')}>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {credentials.map(item => (
                                                <SelectItem key={item.id} value={item.id}>
                                                    {item.workspaceName}
                                                </SelectItem>
                                            ))}
                                            <SelectItem value="new">{t('LinearAnotherWorkspace')}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                )}
                                {credential?.status === 'active' && (
                                    <Button
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() => {
                                            setChanging(!changing);
                                            setToken('');
                                            saveToken.reset();
                                            save.reset();
                                        }}
                                    >
                                        {t(changing ? 'Cancel' : 'NotionUpdateToken')}
                                    </Button>
                                )}
                            </div>
                        )}
                        {editingToken ? (
                            <form
                                className="space-y-3"
                                onSubmit={event => {
                                    event.preventDefault();
                                    if (token.trim() && !busy) saveToken.mutate();
                                }}
                            >
                                <p className="text-sm text-muted-foreground">
                                    {t('NotionInstructions')}{' '}
                                    <a className="underline underline-offset-2" href="https://app.notion.com/developers/connections" target="_blank" rel="noopener noreferrer">
                                        {t('NotionManageIntegrations')}
                                    </a>
                                </p>
                                <label className="block space-y-2 text-sm font-medium">
                                    <span>{t('NotionToken')}</span>
                                    <Input
                                        type="password"
                                        autoComplete="off"
                                        spellCheck={false}
                                        maxLength={4096}
                                        disabled={busy}
                                        value={token}
                                        onChange={event => setToken(event.target.value)}
                                    />
                                </label>
                                {credential && <p className="text-xs text-muted-foreground">{t('NotionSharedToken')}</p>}
                                <Button disabled={busy || !token.trim()} type="submit">
                                    {t(saveToken.isPending ? 'LinearSaving' : credential ? 'NotionUpdateToken' : 'NotionVerify')}
                                </Button>
                            </form>
                        ) : (
                            <>
                                <form
                                    className="flex gap-2"
                                    onSubmit={event => {
                                        event.preventDefault();
                                        if (search === searchText.trim()) void pages.refetch();
                                        else setSearch(searchText.trim());
                                    }}
                                >
                                    <Input
                                        aria-label={t('NotionSearch')}
                                        placeholder={t('NotionSearch')}
                                        value={searchText}
                                        maxLength={160}
                                        onChange={event => setSearchText(event.target.value)}
                                    />
                                    <Button variant="outline" type="submit">
                                        {t('LinearSearch')}
                                    </Button>
                                    <Button
                                        variant="outline"
                                        type="button"
                                        size="icon"
                                        aria-label={t('NotionRefresh')}
                                        disabled={pages.isFetching}
                                        onClick={() => void pages.refetch()}
                                    >
                                        <RefreshCw className={pages.isFetching ? 'animate-spin' : ''} />
                                    </Button>
                                </form>
                                <div className="max-h-52 space-y-1 overflow-auto rounded-md border p-2">
                                    {pages.isPending && <DelayedLoader label={t('Loading')} />}
                                    {pages.isSuccess && !nodes.size && <p className="p-2 text-sm text-muted-foreground">{t('NotionEmpty')}</p>}
                                    {Array.from(nodes, ([id, name]) => (
                                        <label key={id} className="flex cursor-pointer items-center gap-2 rounded p-1.5 text-sm hover:bg-muted">
                                            <Checkbox
                                                checked={id in selection}
                                                disabled={busy || (!(id in selection) && pageIds.length >= 100)}
                                                onCheckedChange={() => toggle(id)}
                                            />
                                            <span className="min-w-0 truncate">{name}</span>
                                        </label>
                                    ))}
                                    {pages.hasNextPage && (
                                        <Button variant="ghost" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
                                            {t('NotionMore')}
                                        </Button>
                                    )}
                                </div>
                                <p className="text-xs text-muted-foreground">{t('NotionPageCount', { count: pageIds.length })}</p>
                                {pageIds.length > 0 && (
                                    <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
                                        {pageIds.map(id => (
                                            <Button size="sm" variant="secondary" key={id} disabled={busy} onClick={() => toggle(id)}>
                                                <span className="max-w-48 truncate">{nodes.get(id) || selection[id] || id}</span>
                                                <X />
                                            </Button>
                                        ))}
                                    </div>
                                )}
                                <label className="flex items-start gap-2 text-sm text-muted-foreground">
                                    <Checkbox className="mt-0.5" checked={confirmed} disabled={busy} onCheckedChange={value => setConfirmed(value === true)} />
                                    {t('NotionSharing')}
                                </label>
                            </>
                        )}
                    </>
                )}
                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {errorText(error)}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="outline" disabled={busy} onClick={close}>
                        {t('Cancel')}
                    </Button>
                    {!editingToken && (
                        <Button disabled={!confirmed || !pageIds.length || busy || !setup.data?.configured} onClick={() => save.mutate()}>
                            {t(save.isPending ? 'LinearSaving' : connector ? 'LinearSaveProjects' : 'LinearConnectAndSync')}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
