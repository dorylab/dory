import { Card, CardHeader, CardTitle, CardContent } from '@/registry/new-york-v4/ui/card';
import { AlertCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { aiErrorMessage, isAiSetupError } from '@/lib/ai/errors';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import { useGuestAi } from '@/components/guest-ai';

type AssistantFallbackCardProps = {
    reason?: string;
    historical?: boolean;
    reportSaveFailed?: boolean;
    hasContent?: boolean;
};

export function AssistantFallbackCard({ reason, historical = false, reportSaveFailed = false, hasContent = false }: AssistantFallbackCardProps) {
    const t = useTranslations('DoryUI');
    const { message } = useGuestAi();
    const needsSetup = isAiSetupError(reason);
    const detail = reason && !needsSetup ? message(aiErrorMessage(reason)) : null;
    if (historical) {
        return (
            <details className="my-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
                <summary className="cursor-pointer">{t('AssistantFallback.HistoricalTitle')}</summary>
                <p className="mt-2 whitespace-pre-wrap break-words">{t('AssistantFallback.HistoricalDescription')}</p>
                {detail && <p className="mt-2 whitespace-pre-wrap text-xs [overflow-wrap:anywhere]">{detail}</p>}
            </details>
        );
    }
    if (needsSetup && !reportSaveFailed) return <AiSetupNotice />;
    return (
        <Card className="mt-3 min-w-0 max-w-full border-destructive/40 bg-destructive/5 [overflow-wrap:anywhere]" data-testid={reportSaveFailed ? 'report-save-error' : undefined}>
            <CardHeader className="min-w-0 space-y-1.5">
                <CardTitle className="text-base font-semibold flex items-center gap-2 text-destructive">
                    <AlertCircle className="h-4 w-4" />
                    {reportSaveFailed ? t('AssistantFallback.ReportNotSavedTitle') : t('AssistantFallback.Title')}
                </CardTitle>
                {detail && !reportSaveFailed && <p className="text-xs text-destructive/80">{detail}</p>}
            </CardHeader>
            <CardContent>
                <p className="text-sm text-foreground">
                    {reportSaveFailed
                        ? t('AssistantFallback.ReportNotSavedDescription')
                        : hasContent
                          ? t('AssistantFallback.PartialDescription')
                          : t('AssistantFallback.Description')}
                </p>
                {reportSaveFailed && detail && (
                    <details className="mt-2 text-xs text-muted-foreground">
                        <summary className="cursor-pointer">{t('AssistantFallback.FailureDetails')}</summary>
                        <p className="mt-2 whitespace-pre-wrap">{detail}</p>
                    </details>
                )}
            </CardContent>
        </Card>
    );
}
