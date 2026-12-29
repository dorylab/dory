'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { buttonVariants } from '@/registry/new-york-v4/ui/button';

export function ReportVersionRemoved({ organization, documentId }: { organization: string; documentId: string }) {
    const t = useTranslations('WorkDocuments.VersionHistory');
    return (
        <div role="alert" className="space-y-3 p-4">
            <p>{t('Removed')}</p>
            <Link href={`/${encodeURIComponent(organization)}/reports/${encodeURIComponent(documentId)}`} className={buttonVariants({ variant: 'outline' })}>
                {t('OpenCurrent')}
            </Link>
        </div>
    );
}
