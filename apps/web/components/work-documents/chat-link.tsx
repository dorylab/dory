'use client';

import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { createContext, useContext, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { bareReferences, chatTarget, type ChatTarget, type ReportReference } from '@/lib/chat-context/link-target';
import type { ChatReference } from '@/lib/chat-context/types';

const Preview = dynamic(() => import('./chat-preview').then(m => m.ChatPreview));
export const ChatReportContext = createContext<ReportReference | undefined>(undefined);

function usePreview() {
    const [opened, setOpened] = useState<{ target: ChatTarget; title: string; trigger: HTMLElement } | null>(null);
    const open = (target: ChatTarget, trigger: HTMLElement) => {
        if (trigger.isConnected) setOpened({ target, trigger, title: trigger.textContent?.trim() || '' });
    };
    const close = () => {
        setOpened(null);
        requestAnimationFrame(() => opened?.trigger.focus({ preventScroll: true }));
    };
    return { opened, open, close };
}

export function ChatLink({ href, children, onClick, ...props }: ComponentProps<'a'>) {
    const { organization } = useParams<{ organization: string }>();
    const organizationId = useOrganizationId();
    const report = useContext(ChatReportContext);
    const { opened, open, close } = usePreview();
    if (!href) return <span>{children}</span>;
    const activate = (event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        const trigger = event.currentTarget;
        const desktop = isDesktopRuntime();
        const target = chatTarget(href, { organizationId, organization, location: window.location.href, desktop, report });
        if (target.kind === 'external') {
            const external = event.metaKey || event.ctrlKey;
            if (desktop && window.chatLinkBridge) {
                void window.chatLinkBridge.open(target.url, external ? 'external' : 'preview').catch(() => open({ kind: 'unavailable' }, trigger));
                return;
            }
            if (external) {
                window.open(target.url, '_blank', 'noopener,noreferrer');
                return;
            }
        }
        open(target, trigger);
    };
    // A native anchor must not dispatch custom schemes via middle click or the context menu.
    const safeHref = /^(?:https?:\/\/|\/(?!\/))/i.test(href) && !/[\u0000-\u001f\\]/.test(href) ? href : '#';
    return (
        <>
            <a {...props} href={safeHref} aria-haspopup="dialog" onClick={activate} onAuxClick={event => event.preventDefault()}>
                {children}
            </a>
            {opened && <Preview target={opened.target} title={opened.title} onClose={close} />}
        </>
    );
}

export function ChatReportButton({
    report,
    onOpen,
    ...props
}: Omit<ComponentProps<'button'>, 'onClick'> & { report: ReportReference; onOpen: (id: string, revision?: number) => void }) {
    const { opened, open, close } = usePreview();
    return (
        <>
            <button {...props} type="button" aria-haspopup="dialog" onClick={event => open({ kind: 'report', report }, event.currentTarget)} />
            {opened && <Preview target={opened.target} title={opened.title} onClose={close} onOpenReport={onOpen} />}
        </>
    );
}

export function ChatMention({ reference, children }: { reference: ChatReference; children: ReactNode }) {
    if (reference.kind === 'table') return children;
    const href =
        reference.kind === 'artifact'
            ? 'dory://artifacts/' + encodeURIComponent(reference.id)
            : 'dory://reports/' + encodeURIComponent(reference.id) + (reference.revision ? '?revision=' + reference.revision : '');
    return (
        <ChatLink href={href} className="max-w-full hover:underline">
            {children}
        </ChatLink>
    );
}

// Keep user-authored text verbatim. Only replace recognized links, never code spans or SQL fences.
const parser = unified().use(remarkParse).use(remarkGfm);
export function ChatText({ text }: { text: string }) {
    if (!/(?:https?:|dory:|\]\()/i.test(text)) return text;
    const parts: ReactNode[] = [];
    let offset = 0;
    function insert(start: number, end: number, href: string, label: string) {
        if (start < offset) return;
        parts.push(
            text.slice(offset, start),
            <ChatLink key={start} href={href} className="underline underline-offset-2">
                {label}
            </ChatLink>,
        );
        offset = end;
    }
    visit(parser.parse(text), node => {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined || start < offset) return;
        if (node.type === 'link') {
            const label = node.children.map(item => ('value' in item ? item.value : '')).join('') || node.url;
            insert(start, end, node.url, label);
        } else if (node.type === 'text') {
            for (const match of bareReferences(text.slice(start, end))) {
                insert(start + match.index, start + match.index + match[0].length, match[0], match[0]);
            }
        }
    });
    return (
        <>
            {parts}
            {text.slice(offset)}
        </>
    );
}
