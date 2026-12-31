'use client';

import { useTranslations } from 'next-intl';

import { CandidateCard } from '@/components/knowledge/candidate-card';
import { useCandidates } from '@/components/knowledge/candidate-client';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { Button } from '@/registry/new-york-v4/ui/button';

export default function AgentPreferencesPage() {
    const t = useTranslations('Experience');
    const { rows, query } = useCandidates({ preferences: true });
    if (query.isPending) return <DelayedLoader />;
    if (query.isError)
        return (
            <div role="alert" className="text-sm text-destructive">
                {t('preferenceError')}
                <Button variant="link" onClick={() => void query.refetch()}>
                    {t('retry')}
                </Button>
            </div>
        );
    return (
        <div className="space-y-6 text-sm">
            <p className="text-muted-foreground">{t('preferenceHint')}</p>
            {(['pending', 'applied'] as const).map(status => {
                const items = rows.filter(entry => entry.kind === 'preference' && entry.status === status);
                if (!items.length && status === 'pending') return null;
                return (
                    <section className="space-y-2" key={status}>
                        <h2 className="font-semibold">{t(status === 'pending' ? 'pendingPreferences' : 'savedPreferences')}</h2>
                        {items.length ? (
                            <div className="divide-y rounded-lg border px-4">
                                {items.map(entry => (
                                    <CandidateCard key={entry.id} candidate={entry} embedded />
                                ))}
                            </div>
                        ) : (
                            <p className="text-muted-foreground">{t('noPreferences')}</p>
                        )}
                    </section>
                );
            })}
        </div>
    );
}
