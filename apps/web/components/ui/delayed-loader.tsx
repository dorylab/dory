'use client';

import { cn } from '@dory/web-utils';
import { LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDelayedLoading } from '@/hooks/useDelayedLoading';
import { Skeleton } from '@/registry/new-york-v4/ui/skeleton';

type DelayedLoaderProps = {
    delay?: number;
    className?: string;
    label?: string;
    variant?: 'spinner' | 'inline' | 'skeleton';
    'aria-hidden'?: boolean | 'true' | 'false';
};

export function DelayedLoader({ delay, className, label, variant = 'spinner', 'aria-hidden': ariaHidden }: DelayedLoaderProps) {
    const t = useTranslations('Common');
    const visible = useDelayedLoading(true, delay);
    const status = { role: 'status', 'aria-label': label ?? t('loading'), 'aria-hidden': !visible || (ariaHidden ?? (variant === 'inline' && !label)) };

    if (variant === 'inline') {
        return <LoaderCircle {...status} className={cn('size-4 shrink-0', visible ? 'motion-safe:animate-spin' : 'invisible', className)} />;
    }

    if (variant === 'skeleton') {
        return (
            <div {...status} className={cn('w-full space-y-3', !visible && 'invisible', className)}>
                <Skeleton className="h-4 w-1/3 motion-reduce:animate-none" />
                <Skeleton className="h-3 w-5/6 motion-reduce:animate-none" />
                <Skeleton className="h-3 w-2/3 motion-reduce:animate-none" />
            </div>
        );
    }

    return (
        <span {...status} className={cn('flex items-center justify-center text-muted-foreground', className)}>
            <LoaderCircle aria-hidden="true" className={cn('size-4', visible ? 'motion-safe:animate-spin' : 'invisible')} />
        </span>
    );
}
