'use client';

import dynamic from 'next/dynamic';
import type { ComponentProps } from 'react';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';

export const MarkdownViewer = dynamic(() => import('@/components/ai-elements/message').then(module => module.MessageResponse), { ssr: false });

export function MarkdownField(props: ComponentProps<typeof Textarea>) {
    return <Textarea className="h-full resize-none rounded-none border-0 font-mono focus-visible:ring-0" {...props} />;
}
