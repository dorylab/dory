'use client';

import { useTranslations } from 'next-intl';
import { CreateTeamForm } from '@/components/create-team-form';
import { Card, CardContent, CardHeader, CardTitle } from '@/registry/new-york-v4/ui/card';

export default function CreateOrganizationClient() {
    const t = useTranslations('TeamNavigation');
    return (
        <div className="mx-auto flex min-h-[70vh] max-w-xl items-center px-6 py-12">
            <Card className="w-full">
                <CardHeader>
                    <CardTitle>{t('Create')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <CreateTeamForm />
                </CardContent>
            </Card>
        </div>
    );
}
