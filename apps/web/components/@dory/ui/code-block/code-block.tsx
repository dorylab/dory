'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/registry/new-york-v4/ui/button';
import { cn } from '@dory/web-utils';
import { Check, Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { CodeBlockLine } from '@/registry/new-york-v4/ui/code-block';
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown';
import { useTheme } from 'next-themes';
import { PrismLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import type { SyntaxHighlighterProps } from 'react-syntax-highlighter';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';

import { studioPrismDarkTheme, studioPrismLightTheme } from './studio-prism-theme';

// Node's ESM loader can expose a CommonJS language as a default namespace.
function prismLanguage<T extends (...args: never[]) => unknown>(language: T | { default: T }): T {
    return typeof language === 'function' ? language : language.default;
}

SyntaxHighlighter.registerLanguage('sql', prismLanguage(sql));
SyntaxHighlighter.registerLanguage('json', prismLanguage(json));
SyntaxHighlighter.registerLanguage('html', prismLanguage(markup));
SyntaxHighlighter.registerLanguage('markdown', prismLanguage(markdown));

const CodeEditor = dynamic(() => import('@/components/@dory/ui/monaco-editor'), { ssr: false });

type ContentType = 'text' | 'sql' | 'json' | 'auto' | 'html' | 'markdown';

interface SmartCodeBlockProps {
    label?: string;
    toolbar?: boolean;
    copyValue?: string;
    lineVariants?: Array<'added' | 'removed' | 'highlighted' | 'default'>;
    contentLabel?: string;
    /** An editor-owned plain text node keeps IME, selections and history intact. */
    contentRef?: React.Ref<HTMLElement>;
    value: string;
    type?: ContentType;
    showLineNumbers?: boolean;
    maxHeightClassName?: string;
    theme?: SyntaxHighlighterProps['style'];
    className?: string;
    variant?: 'default' | 'soft' | 'bare' | 'codex';
    forceThemeMode?: 'light' | 'dark';
    onCopy?: () => void;
    copyLabel?: string;
    actions?: React.ReactNode;
    onValueChange?: (value: string) => void;
}

// Editors supply the text via contentRef. Their clipboard serializer needs
// the same content element without the toolbar, theme classes or providers.
SmartCodeBlock.Content = function SmartCodeContent({ contentRef, clipboard }: { contentRef: React.Ref<HTMLElement>; clipboard?: boolean }) {
    return (
        <pre className={clipboard ? undefined : 'm-0 bg-transparent! p-0! font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]'}>
            <code className={clipboard ? undefined : 'bg-transparent! p-0! text-inherit!'} ref={contentRef} />
        </pre>
    );
};

export function SmartCodeBlock({
    label,
    toolbar,
    copyValue,
    lineVariants,
    contentLabel,
    contentRef,
    value,
    type = 'auto',
    className,
    showLineNumbers = false,
    maxHeightClassName = 'max-h-80',
    theme,
    variant = 'default',
    forceThemeMode,
    onCopy,
    copyLabel,
    actions,
    onValueChange,
}: SmartCodeBlockProps) {
    const t = useTranslations('DoryUI.CopyButton');
    const [copied, setCopied] = React.useState(false);
    const { resolvedTheme } = useTheme();

    const effectiveType = React.useMemo<Exclude<ContentType, 'auto'>>(() => {
        if (type !== 'auto') return type;

        const trimmed = value.trim();

        if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && isJson(trimmed)) {
            return 'json';
        }

        const upper = trimmed.slice(0, 200).toUpperCase();
        if (/\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bCREATE\b|\bALTER\b|\bDROP\b|\bFROM\b|\bWHERE\b/.test(upper)) {
            return 'sql';
        }

        return 'text';
    }, [type, value]);

    const language = effectiveType === 'text' ? undefined : effectiveType;

    const finalTheme = React.useMemo<SyntaxHighlighterProps['style'] | undefined>(() => {
        if (theme) return theme;

        const mode = forceThemeMode ?? (resolvedTheme === 'dark' ? 'dark' : 'light');

        return mode === 'dark' ? studioPrismDarkTheme : studioPrismLightTheme;
    }, [theme, forceThemeMode, resolvedTheme]);

    async function handleCopy() {
        let copiedSuccessfully = false;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(copyValue ?? value);
                copiedSuccessfully = true;
            } catch {
                copiedSuccessfully = false;
            }
        }

        if (!copiedSuccessfully) {
            const ta = document.createElement('textarea');
            ta.value = copyValue ?? value;
            ta.setAttribute('readonly', 'true');
            ta.style.position = 'fixed';
            ta.style.top = '0';
            ta.style.left = '0';
            ta.style.opacity = '0';
            ta.style.pointerEvents = 'none';
            document.body.appendChild(ta);
            ta.select();
            try {
                copiedSuccessfully = document.execCommand('copy');
            } finally {
                document.body.removeChild(ta);
            }
        }

        if (copiedSuccessfully) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
            onCopy?.();
        }
    }

    const contentNode = contentRef ? (
        <SmartCodeBlock.Content contentRef={contentRef} />
    ) : lineVariants ? (
        <pre className="m-0 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
            <code>
                {value
                    .replace(/\r?\n$/, '')
                    .split(/\r?\n/)
                    .map((line, i) => (
                        <CodeBlockLine key={i} variant={lineVariants[i]}>
                            {line}
                        </CodeBlockLine>
                    ))}
            </code>
        </pre>
    ) : language == null || value.length > 100_000 ? (
        <pre className="m-0 font-mono text-xs leading-5 text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">
            <code>{value}</code>
        </pre>
    ) : (
        <SyntaxHighlighter
            language={language}
            style={finalTheme}
            showLineNumbers={showLineNumbers}
            customStyle={{
                margin: 0,
                background: 'transparent',
                fontSize: '12px',
                padding: 0,
                overflowWrap: 'anywhere',
                lineHeight: '1.625',
                fontFamily: 'var(--font-mono, monospace)',
            }}
            codeTagProps={{
                style: { fontFamily: 'var(--font-mono, monospace)', fontSize: 'inherit', wordBreak: 'normal' },
            }}
            wrapLongLines
        >
            {value}
        </SyntaxHighlighter>
    );

    const copyText = copied ? t('Copied') : (copyLabel ?? t('Copy'));
    const controls = (
        <>
            <Button
                type="button"
                contentEditable={false}
                size={toolbar ? 'sm' : 'icon'}
                variant="ghost"
                className={cn(toolbar ? 'h-7 gap-1.5 px-2 text-xs' : 'size-6 bg-background/90 shadow-sm', !toolbar && variant === 'bare' && 'size-5')}
                aria-label={copyText}
                title={copyText}
                onClick={handleCopy}
            >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {toolbar && copyText}
            </Button>
            {actions}
        </>
    );
    return (
        <div data-dory-code-block={effectiveType} className={cn('not-prose flex min-w-0 flex-col gap-1.5 text-start', className)}>
            {toolbar ? (
                <div className="flex flex-wrap items-center justify-end gap-1">
                    <span className="me-auto text-sm font-medium">{label}</span>
                    {controls}
                </div>
            ) : label ? (
                <span className="text-xs font-medium text-muted-foreground">{label}</span>
            ) : null}
            <div
                className={cn(
                    'relative group overflow-hidden',
                    variant === 'codex'
                        ? 'rounded-none bg-muted/38'
                        : variant === 'soft'
                          ? 'rounded-xl bg-muted/50'
                          : variant === 'bare'
                            ? 'rounded-lg bg-transparent'
                            : 'rounded-lg border bg-muted/40',
                    onValueChange && 'p-3',
                    maxHeightClassName,
                )}
            >
                {!toolbar && (
                    <div
                        className={cn(
                            'absolute end-1 top-1 z-10 flex items-center gap-1.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                            (copied || actions) && 'opacity-100!',
                        )}
                    >
                        {controls}
                    </div>
                )}
                {onValueChange ? (
                    <CodeEditor
                        height="10rem"
                        language={language ?? 'plaintext'}
                        value={value}
                        onChange={next => onValueChange(next ?? '')}
                        options={{
                            ariaLabel: label,
                            automaticLayout: true,
                            editContext: false,
                            minimap: { enabled: false },
                            lineNumbers: showLineNumbers ? 'on' : 'off',
                            folding: showLineNumbers,
                            lineDecorationsWidth: showLineNumbers ? undefined : 0,
                            scrollBeyondLastLine: false,
                            wordWrap: 'on',
                            tabFocusMode: true,
                        }}
                    />
                ) : (
                    <div
                        dir="ltr"
                        aria-label={contentLabel}
                        className={cn(
                            'relative min-w-0 overflow-auto',
                            variant === 'codex'
                                ? 'rounded-none bg-transparent px-5 py-4'
                                : variant === 'soft'
                                  ? 'rounded-xl bg-transparent p-4'
                                  : variant === 'bare'
                                    ? 'rounded-lg bg-transparent px-2 py-1.5'
                                    : 'rounded-lg bg-card p-3',
                            maxHeightClassName,
                        )}
                    >
                        {contentNode}
                    </div>
                )}
            </div>
        </div>
    );
}

function isJson(text: string): boolean {
    try {
        JSON.parse(text);
        return true;
    } catch {
        return false;
    }
}
