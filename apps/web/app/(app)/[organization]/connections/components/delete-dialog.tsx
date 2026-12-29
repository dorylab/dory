'use client';

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Trash2 } from 'lucide-react';
import { DelayedLoader } from '@/components/ui/delayed-loader';

type Props = {
    open: boolean;
    onConfirm: () => void;
    onCancel: () => void;
    loading?: boolean;
};

export function DeleteDialog({ open, onConfirm, onCancel, loading }: Props) {
    const t = useTranslations('Connections');

    return (
        <AlertDialog open={open} onOpenChange={v => !v && onCancel()}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t('Delete Dialog Title')}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t('Delete Dialog Description')}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel className="cursor-pointer" onClick={onCancel}>
                        {t('Cancel')}
                    </AlertDialogCancel>
                    <AlertDialogAction variant="destructive" onClick={onConfirm}>
                        {loading && <DelayedLoader variant="inline" />}
                        {!loading && <Trash2 className="h-4 w-4" />}
                        {t('Confirm')}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
