'use client';

import { Settings2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useAiSettings } from '@/lib/client/ai-settings';
import { useGuestAi } from '@/components/guest-ai';
import { Alert, AlertDescription, AlertTitle } from '@/registry/new-york-v4/ui/alert';
import { Button } from '@/registry/new-york-v4/ui/button';

export function AiSetupNotice({ canManage, consentRequired = false }: { canManage?: boolean; consentRequired?: boolean }) {
    const t = useTranslations('AiSetup');
    const cloud = useTranslations('GuestAi');
    const settings = useAiSettings();
    const ai = useGuestAi();
    const editable = canManage ?? settings.canManage;
    return (
        <Alert data-testid="ai-setup-notice" className="my-2 min-w-0 max-w-full gap-y-1 [overflow-wrap:anywhere]">
            <Settings2 aria-hidden />
            <AlertTitle className="min-w-0 line-clamp-none">{consentRequired ? cloud('off') : t('Title')}</AlertTitle>
            <AlertDescription className="min-w-0 gap-3">
                {!editable ? <p>{t('ContactAdmin')}</p> : !consentRequired ? <p>{t('Description')}</p> : null}
                <div className="flex min-w-0 max-w-full flex-wrap gap-2">
                    {consentRequired && (
                        <Button size="sm" type="button" className="h-auto min-h-8 max-w-full whitespace-normal py-1" onClick={ai.enable} disabled={ai.busy}>
                            {cloud('enable')}
                        </Button>
                    )}
                    {editable && (
                        <Button asChild size="sm" variant={consentRequired ? 'outline' : 'default'} className="h-auto min-h-8 max-w-full whitespace-normal py-1">
                            <Link href={settings.href}>{consentRequired ? t('OwnModel') : t('Action')}</Link>
                        </Button>
                    )}
                </div>
            </AlertDescription>
        </Alert>
    );
}
