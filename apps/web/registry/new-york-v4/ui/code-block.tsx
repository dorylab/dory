'use client';

/*
 * Adapted from shadcn/ui Code Block (base-nova) for the Dory theme.
 * MIT License
 *
 * Copyright (c) 2023 shadcn
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Check, Copy, AlertCircle } from 'lucide-react';
import { cn } from '@dory/web-utils';
import { Button } from '@/registry/new-york-v4/ui/button';

const codeBlockVariants = cva(
    'group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg border bg-code text-xs focus-within:ring-2 focus-within:ring-ring/50',
    {
        variants: {
            variant: {
                default: 'text-code-foreground',
                destructive: 'border-destructive/30 text-destructive dark:border-destructive/40',
            },
        },
        defaultVariants: { variant: 'default' },
    },
);

export function CodeBlock({
    className,
    variant = 'default',
    size = 'default',
    ...props
}: React.ComponentProps<'div'> & VariantProps<typeof codeBlockVariants> & { size?: 'default' | 'sm' }) {
    return <div data-slot="code-block" data-variant={variant} data-size={size} className={cn(codeBlockVariants({ variant }), className)} {...props} />;
}

export function CodeBlockHeader({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="code-block-header"
            className={cn(
                'flex min-w-0 shrink-0 items-center justify-between gap-2 border-b bg-card px-3 py-1 text-muted-foreground group-data-[size=sm]/code-block:px-2.5 group-data-[variant=destructive]/code-block:text-destructive',
                className,
            )}
            {...props}
        />
    );
}

export function CodeBlockTitle({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="code-block-title"
            className={cn(
                "min-w-0 truncate font-sans text-sm font-medium text-foreground group-data-[size=sm]/code-block:text-xs group-data-[variant=destructive]/code-block:text-destructive [&_svg]:pointer-events-none [&_svg]:inline-block [&_svg]:align-middle [&_svg:not([class*='size-'])]:size-3.5 *:[svg]:me-1.5",
                className,
            )}
            {...props}
        />
    );
}

export function CodeBlockActions({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="code-block-actions"
            className={cn(
                '-my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1 [[data-slot=code-block]>&]:absolute [[data-slot=code-block]>&]:end-2 [[data-slot=code-block]>&]:top-2 [[data-slot=code-block]>&]:z-10 [[data-slot=code-block]>&]:m-0 [[data-slot=code-block]>&]:opacity-0 [[data-slot=code-block]>&]:transition-opacity [[data-slot=code-block]>&]:group-focus-within/code-block:opacity-100 [[data-slot=code-block]>&]:group-hover/code-block:opacity-100 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:end-1.5 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:top-1.5 [[data-slot=code-block]>&]:pointer-coarse:opacity-100 [[data-slot=code-block]>&]:*:[button]:bg-background [[data-slot=code-block]>&]:*:[button]:ring-1 [[data-slot=code-block]>&]:*:[button]:ring-foreground/10',
                className,
            )}
            {...props}
        />
    );
}

export function CodeBlockCopyButton({
    value,
    label,
    copied,
    failed,
    onClick,
    ...props
}: React.ComponentProps<typeof Button> & { value: string; label: string; copied: string; failed: string }) {
    const [feedback, setFeedback] = React.useState<'copied' | 'failed' | null>(null);
    React.useEffect(() => {
        if (!feedback) return;
        const timer = setTimeout(() => setFeedback(null), 2000);
        return () => clearTimeout(timer);
    }, [feedback]);

    async function copy() {
        try {
            await navigator.clipboard.writeText(value);
            setFeedback('copied');
        } catch {
            // Self-hosted HTTP origins may not expose the Clipboard API.
            const input = document.createElement('textarea');
            input.value = value;
            input.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
            const focused = document.activeElement;
            document.body.appendChild(input);
            try {
                input.select();
                setFeedback(document.execCommand('copy') ? 'copied' : 'failed');
            } catch {
                setFeedback('failed');
            } finally {
                input.remove();
                if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
            }
        }
    }

    const notice = feedback === 'copied' ? copied : feedback === 'failed' ? failed : '';
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-slot="code-block-copy-button"
            data-copied={feedback === 'copied' || undefined}
            aria-label={notice || label}
            title={notice || label}
            onClick={event => {
                onClick?.(event);
                if (!event.defaultPrevented) void copy();
            }}
            {...props}
        >
            {feedback === 'copied' ? <Check /> : feedback === 'failed' ? <AlertCircle /> : <Copy />}
            <span aria-live="polite" className="sr-only">
                {notice}
            </span>
        </Button>
    );
}

export function CodeBlockContent({ className, children, wrap = false, ...props }: React.ComponentProps<'pre'> & { wrap?: boolean }) {
    return (
        <pre
            data-slot="code-block-content"
            data-wrap={wrap || undefined}
            dir="ltr"
            tabIndex={0}
            className={cn(
                'min-h-0 min-w-0 overflow-auto py-2 text-start font-mono leading-relaxed outline-none data-wrap:whitespace-pre-wrap data-wrap:[overflow-wrap:anywhere]',
                className,
            )}
            {...props}
        >
            <code data-slot="code-block-code" className={cn('grid min-h-lh content-start', wrap ? 'min-w-0' : 'min-w-max')}>
                {children}
            </code>
        </pre>
    );
}

const codeBlockLineVariants = cva(
    'relative block min-h-lh px-3 group-data-[size=sm]/code-block:px-2.5 before:absolute before:start-2 before:top-0 before:select-none before:font-bold',
    {
        variants: {
            variant: {
                default: '',
                added: "bg-primary/10 ps-6 before:text-primary before:content-['+']",
                removed: "bg-destructive/10 ps-6 before:text-destructive before:content-['−']",
                highlighted: 'bg-code-highlight',
            },
        },
        defaultVariants: { variant: 'default' },
    },
);

export function CodeBlockLine({ className, variant = 'default', children, ...props }: React.ComponentProps<'span'> & VariantProps<typeof codeBlockLineVariants>) {
    return (
        <span data-slot="code-block-line" data-variant={variant} className={cn(codeBlockLineVariants({ variant }), className)} {...props}>
            <span data-slot="code-block-line-content" className="min-w-0">
                {children === '' || children == null ? '\n' : children}
            </span>
        </span>
    );
}

export function CodeBlockFooter({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="code-block-footer"
            className={cn(
                'flex min-w-0 shrink-0 items-center gap-2 px-3 pb-3 text-muted-foreground group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:pb-2.5',
                className,
            )}
            {...props}
        />
    );
}
