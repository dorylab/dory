'use client';

import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isConnectorSyncing } from '@dory/shared/utils/knowledge-directory';
import { executeActionClient } from '@/lib/actions/client';
import { DocumentBrowser, type BrowserWorkspace } from './document-browser';
import type { DirectoryData } from './document-directory';
import type { KnowledgeModelView } from './knowledge-page.client';
import type { KnowledgeSourceSummary } from './knowledge-sources-panel';

export function KnowledgeDocumentsPanel({
    model,
    organization,
    sources,
    sourcesPending,
    sourcesError,
    workspace,
    children,
}: {
    model: KnowledgeModelView;
    organization: string;
    sources: KnowledgeSourceSummary[];
    sourcesPending: boolean;
    sourcesError?: string;
    workspace: BrowserWorkspace;
    children: React.ReactNode;
}) {
    const client = useQueryClient();
    const syncing = (data?: DirectoryData) => data?.connectors.some(isConnectorSyncing);
    const directory = useQuery({
        queryKey: ['knowledge-model', model.id, 'directory'],
        queryFn: () => executeActionClient<DirectoryData>('knowledge.listDirectory', { knowledgeModelId: model.id }, { organizationId: organization }),
        refetchInterval: query => (!query.state.error && syncing(query.state.data) ? 2000 : false),
    });
    const previousSync = useRef<string | null>(null);
    useEffect(() => {
        if (previousSync.current === model.id && !syncing(directory.data)) {
            void client.invalidateQueries({ queryKey: ['knowledge-model', model.id, 'knowledge-sources'] });
        }
        previousSync.current = syncing(directory.data) ? model.id : null;
    }, [client, model.id, directory.data]);
    return (
        <DocumentBrowser
            key={model.id}
            workspace={workspace}
            alternate={children}
            model={model}
            organization={organization}
            sources={sources}
            sourcesPending={sourcesPending}
            sourcesError={sourcesError}
            directory={directory.data}
            directoryPending={directory.isPending}
            directoryError={directory.error?.message}
        />
    );
}
