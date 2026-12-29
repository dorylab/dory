'use client';

import { Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useAiSettings } from '@/lib/client/ai-settings';
import { useGuestAi } from '@/components/guest-ai';
import { Alert } from '@/registry/new-york-v4/ui/alert';
import { cn } from '@dory/web-utils';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';

export function AiSetupNotice({ canManage, consentRequired = false }: { canManage?: boolean; consentRequired?: boolean }) {
    const t = useTranslations('AiSetup');
    const cloud = useTranslations('GuestAi');
    const settings = useAiSettings();
    const ai = useGuestAi();
    const editable = canManage ?? settings.canManage;
    return (
        <Alert data-testid="ai-setup-notice" className="my-2 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-transparent bg-muted/60 px-3 py-2 [overflow-wrap:anywhere]">
            <div className="flex min-w-0 flex-auto items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Sparkles className="size-4" aria-hidden />
                </span>
                <div className="min-w-0">
                    <div className="text-sm font-medium">{consentRequired ? cloud('off') : t('Title')}</div>
                    {!editable || !consentRequired ? <p className="text-xs text-muted-foreground">{t(editable ? 'Description' : 'ContactAdmin')}</p> : null}
                </div>
            </div>
            {(consentRequired || editable) && (
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                    {consentRequired && (
                        <Button size="sm" type="button" className="h-auto min-h-7 max-w-full whitespace-normal px-2.5 py-1 text-xs" onClick={ai.enable} disabled={ai.busy}>
                            {cloud('enable')}
                        </Button>
                    )}
                    {editable && (
                        <Link
                            href={settings.href}
                            className={cn(
                                buttonVariants({ variant: consentRequired ? 'ghost' : 'default', size: 'sm' }),
                                'h-auto min-h-7 max-w-full whitespace-normal px-2.5 py-1 text-xs',
                            )}
                        >
                            {consentRequired ? t('OwnModel') : t('Action')}
                        </Link>
                    )}
                </div>
            )}
        </Alert>
    );
}
