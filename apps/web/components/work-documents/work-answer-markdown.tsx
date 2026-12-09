'use client';

import { useMemo, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { Root } from 'hast';
import { defaultRehypePlugins, type ExtraProps } from 'streamdown';
import { visit } from 'unist-util-visit';

import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { MessageResponse } from '@/components/ai-elements/message';
import { KnowledgePreviewDialog, type KnowledgePreview } from '@/components/knowledge-citations';
import { Dialog, DialogContent, DialogTitle } from '@/registry/new-york-v4/ui/dialog';

const ArtifactPreview = dynamic(() => import('./agent-resource-preview').then(module => module.AgentArtifactPreview));

type Target = Omit<KnowledgePreview, 'title'> | { kind: 'artifact'; id: string };

declare module 'hast' {
    interface ElementData {
        workCitation?: Target;
    }
}

function citationTarget(href: string, organization: string): Target | null {
    if (typeof window === 'undefined') return null;
    try {
        const url = new URL(href, window.location.href);
        // Desktop can assign a different loopback port after a restart.
        const desktopLink = isDesktopRuntime() && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (url.origin !== window.location.origin && !desktopLink) return null;
        const match = /^\/([^/]+)\/(knowledge|artifacts)\/([^/]+)\/?$/.exec(url.pathname);
        if (!match || decodeURIComponent(match[1]) !== organization) return null;
        const resourceId = decodeURIComponent(match[3]);
        if (match[2] === 'artifacts') return { kind: 'artifact', id: resourceId };
        const tab = url.searchParams.get('tab');
        const parameter = tab === 'queries' ? 'query' : tab === 'documents' ? 'file' : tab === 'sources' ? 'source' : null;
        const id = parameter && url.searchParams.get(parameter);
        if (!id) return null;
        return { kind: tab === 'queries' ? 'queries' : tab === 'documents' && id === 'guide' ? 'guide' : 'sources', id, knowledgeModelId: resourceId };
    } catch {
        return null;
    }
}

function CitationLink({ children, node }: ExtraProps & { children?: ReactNode }) {
    const target = node?.data?.workCitation;
    const trigger = useRef<HTMLButtonElement>(null);
    const [title, setTitle] = useState<string | null>(null);
    const [page, setPage] = useState(0);
    function close() {
        setTitle(null);
        setPage(0);
        requestAnimationFrame(() => trigger.current?.focus());
    }
    if (!target) return null;
    return (
        <>
            <button
                type="button"
                ref={trigger}
                aria-haspopup="dialog"
                className="wrap-anywhere text-left font-medium text-primary underline"
                onClick={event => setTitle(event.currentTarget.textContent?.replace(/\s*·\s*[0-9a-f]{12}$/i, '').trim() || target.id)}
            >
                {children}
            </button>
            {title !== null &&
                (target.kind === 'artifact' ? (
                    <Dialog open onOpenChange={open => !open && close()}>
                        <DialogContent aria-describedby={undefined} className="flex max-h-[85dvh] flex-col sm:max-w-4xl">
                            <DialogTitle className="sr-only">{title}</DialogTitle>
                            <ArtifactPreview artifactId={target.id} page={page} onPageChange={setPage} />
                        </DialogContent>
                    </Dialog>
                ) : (
                    <KnowledgePreviewDialog preview={{ ...target, title }} onClose={close} />
                ))}
        </>
    );
}

const components = { 'work-citation': CitationLink };

export function WorkAnswerMarkdown({ children }: { children: string }) {
    const organization = useOrganizationId();
    const rehypePlugins = useMemo(
        () => [
            ...Object.values(defaultRehypePlugins),
            () => (tree: Root) => {
                visit(tree, 'element', node => {
                    if (node.tagName !== 'a' || typeof node.properties.href !== 'string') return;
                    const target = citationTarget(node.properties.href, organization);
                    if (target) {
                        node.tagName = 'work-citation';
                        node.data = { ...node.data, workCitation: target };
                        node.properties = {};
                    }
                });
            },
        ],
        [organization],
    );
    return (
        <MessageResponse components={components} rehypePlugins={rehypePlugins}>
            {children}
        </MessageResponse>
    );
}
