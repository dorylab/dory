'use client';

import { bareReferences } from '@/lib/chat-context/link-target';
import type { Root, ElementContent } from 'hast';
import { defaultRehypePlugins, type ExtraProps } from 'streamdown';
import type { ComponentProps } from 'react';
import { SKIP, visit } from 'unist-util-visit';
import { MessageResponse } from '@/components/ai-elements/message';
import { ChatLink } from './chat-link';

// Carry Dory links through the standard sanitizer as inert fragments. The click
// handler resolves the decoded value against the current organization and message.
const prefix = '#dory-reference/';
function preserveDoryReferences() {
    return (tree: Root) => {
        visit(tree, 'element', node => {
            if (node.tagName === 'code' || node.tagName === 'pre') return SKIP;
            if (node.tagName === 'a') {
                const href = node.properties.href;
                if (typeof href === 'string' && href.startsWith('dory://')) node.properties.href = prefix + encodeURIComponent(href);
                return SKIP;
            }
            if (!node.children.some(child => child.type === 'text' && child.value.includes('dory://'))) return;
            node.children = node.children.flatMap((child): ElementContent[] => {
                if (child.type !== 'text') return [child];
                const parts: ElementContent[] = [];
                let offset = 0;
                for (const match of bareReferences(child.value)) {
                    if (match.index > offset) parts.push({ type: 'text', value: child.value.slice(offset, match.index) });
                    parts.push({ type: 'element', tagName: 'a', properties: { href: prefix + encodeURIComponent(match[0]) }, children: [{ type: 'text', value: match[0] }] });
                    offset = match.index + match[0].length;
                }
                if (offset < child.value.length) parts.push({ type: 'text', value: child.value.slice(offset) });
                return parts;
            });
        });
    };
}

function CitationLink({ href, children, title }: ComponentProps<'a'> & ExtraProps) {
    if (href?.startsWith(prefix)) {
        try {
            href = decodeURIComponent(href.slice(prefix.length));
        } catch {
            href = undefined;
        }
        if (!href?.startsWith('dory://')) return <span>{children}</span>;
    }
    return (
        <ChatLink href={href} className="wrap-anywhere text-left font-medium text-primary underline underline-offset-2" title={title}>
            {children}
        </ChatLink>
    );
}

const components = { a: CitationLink };
const rehypePlugins = [preserveDoryReferences, ...Object.values(defaultRehypePlugins)];
export function WorkAnswerMarkdown({ children }: { children: string }) {
    return (
        <MessageResponse components={components} rehypePlugins={rehypePlugins}>
            {children}
        </MessageResponse>
    );
}
