'use client';

import type { UIMessage } from 'ai';
import { GitBranch, CornerDownRight, RotateCcw, ArrowUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { WorkBranchSource } from '@dory/shared/types/work-turn';

import { Button } from '@/registry/new-york-v4/ui/button';
import type { ChatMetadata } from '@/lib/chat-context/types';

export function WorkTurnActions({
    message,
    disabled,
    onLocate,
    onBranch,
    onSuggestion,
    latest,
    onOriginal,
    onRegenerate,
}: {
    message: UIMessage;
    disabled: boolean;
    onLocate: (source: WorkBranchSource) => void;
    onBranch: (message: UIMessage) => void;
    onSuggestion: (text: string) => void;
    latest: boolean;
    onOriginal?: () => void;
    onRegenerate?: () => void;
}) {
    const t = useTranslations('WorkConversationActions');
    const meta = message.metadata as ChatMetadata | undefined;
    if (message.role === 'user')
        return (
            <div className="flex flex-wrap items-center justify-end gap-2">
                {meta?.branchFrom && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1 text-xs text-muted-foreground"
                        disabled={disabled}
                        onClick={() => onLocate(meta.branchFrom!)}
                    >
                        <CornerDownRight className="size-3" />
                        {t('BranchFrom')}
                    </Button>
                )}
                <Button type="button" size="sm" variant="ghost" disabled={disabled} className="h-6 gap-1 px-1 text-xs text-muted-foreground" onClick={() => onBranch(message)}>
                    <GitBranch className="size-3" />
                    {t('Branch')}
                </Button>
            </div>
        );
    return (
        <>
            {(onOriginal || onRegenerate) && (
                <div className="flex flex-wrap items-center gap-2">
                    {onOriginal && (
                        <Button type="button" variant="ghost" className="h-6 px-1 text-xs text-muted-foreground" onClick={onOriginal}>
                            <ArrowUp className="size-3" />
                            {t('OriginalQuestion')}
                        </Button>
                    )}
                    {onRegenerate && (
                        <Button type="button" variant="ghost" disabled={disabled} className="h-6 px-1 text-xs text-muted-foreground" onClick={onRegenerate}>
                            <RotateCcw className="size-3" />
                            {t('Regenerate')}
                        </Button>
                    )}
                </div>
            )}
            {meta?.steering?.text && (
                <p className="my-1 text-xs text-muted-foreground" role="status">
                    {t('Redirected')} · {meta.steering.text}
                </p>
            )}
            {latest && meta?.clarifications?.length && (
                <div className="flex flex-wrap gap-2">
                    {meta.clarifications.map(option => (
                        <Button
                            key={option.answer}
                            disabled={disabled}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-auto max-w-full whitespace-normal text-left"
                            onClick={() => onSuggestion(option.answer)}
                        >
                            {option.answer}. {option.label}
                        </Button>
                    ))}
                </div>
            )}
        </>
    );
}
