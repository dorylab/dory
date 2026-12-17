'use client';

import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { AiAuthorization, AppsClient } from '@getdory/app-protocol';

import { useAppError } from '@/lib/apps/client';
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { Button } from '@/registry/new-york-v4/ui/button';

export type AiPrompt = { request: AiAuthorization; model: string; provider: string; finish: (accepted: boolean) => void };

export function AiAccess({ prompt, app, connection }: { prompt: AiPrompt; app: string; connection: string }) {
    const t = useTranslations('AppBackend');
    const tc = useTranslations('Connections');
    const { request, finish } = prompt;
    const count = request.purpose === 'rerank' ? request.candidateK : 0;
    const bytes = new TextEncoder().encode(request.text).length + Math.min(count * 4096, 512 * 1024);
    return (
        <AlertDialog
            open
            onOpenChange={open => {
                if (!open) finish(false);
            }}
        >
            <AlertDialogContent className="max-h-[90vh] overflow-auto">
                <AlertDialogHeader>
                    <AlertDialogTitle>{t('consentTitle', { app })}</AlertDialogTitle>
                    <AlertDialogDescription>{t('aiDestination', { provider: prompt.provider, model: prompt.model })}</AlertDialogDescription>
                </AlertDialogHeader>
                <div className="space-y-2 text-sm wrap-anywhere">
                    <div>
                        {connection} / {request.table} · v{request.version}
                    </div>
                    <div>{request.purpose === 'rerank' ? t('aiFields', { count, fields: request.fields.join(', ') }) : t('aiVector', { column: request.column })}</div>
                    <div>{t('aiQuery')}</div>
                    <pre className="max-h-36 overflow-auto rounded-md bg-muted p-3 font-sans whitespace-pre-wrap">{request.text}</pre>
                    <p className="text-xs text-muted-foreground">{t('aiLimit', { bytes })}</p>
                </div>
                <AlertDialogFooter>
                    <AlertDialogCancel>{tc('Cancel')}</AlertDialogCancel>
                    <Button onClick={() => finish(true)}>{t('allow')}</Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

export function RevokeAi({ client, appId, connectionId }: { client: Pick<AppsClient, 'backendManage'>; appId: string; connectionId: string }) {
    const t = useTranslations('AppBackend');
    const error = useAppError();
    const revoke = useMutation({
        mutationFn: async () => {
            if (!client.backendManage) throw Error('FORBIDDEN');
            return client.backendManage(appId, connectionId, { action: 'ai.revoke' });
        },
        retry: false,
        networkMode: 'always',
    });
    return (
        <div className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="outline" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
                {t('aiRevoke')}
            </Button>
            {revoke.isSuccess && (
                <span role="status" className="text-muted-foreground">
                    {t('aiRevoked')}
                </span>
            )}
            {revoke.isError && (
                <span role="alert" className="text-destructive">
                    {error(revoke.error)}
                </span>
            )}
        </div>
    );
}
