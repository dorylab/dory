'use client';

import { useTranslations } from 'next-intl';

import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';

export function EmbedCode({ value }: { value: string }) {
    const t = useTranslations('ReportPublish');
    return (
        <div className="min-w-0" data-testid="report-publication-embed">
            <SmartCodeBlock label={t('result')} type="html" value={value} copyLabel={t('copy')} maxHeightClassName="max-h-64" />
        </div>
    );
}

/** Keep prose inert. Fenced code is highlighted, never interpreted as markup, a URL or a tool invocation. */
export function SharedText({ text }: { text: string }) {
    const t = useTranslations('ReportPublish');
    const parts = text.split(/(?:^`{3}([^\n`]{0,40})\r?\n([\s\S]*?)^`{3}\s*$)/gm);
    return (
        <div className="min-w-0 whitespace-pre-wrap break-words">
            {parts.map((part, i) => {
                if (i % 3 === 0) return part;
                if (i % 3 === 2) return null;
                const language = part.trim().toLowerCase();
                const type = language === 'html' || language === 'sql' || language === 'json' || language === 'markdown' ? language : 'text';
                return <SmartCodeBlock key={i} type={type} value={parts[i + 1]} label={part.trim() || undefined} copyLabel={t('copy')} maxHeightClassName="max-h-64" />;
            })}
        </div>
    );
}
