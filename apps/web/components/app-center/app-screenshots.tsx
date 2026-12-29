'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { useQueries } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ImageIcon, ImageOff } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { useAppsClient } from '@/lib/apps/transport';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, type CarouselApi } from '@/registry/new-york-v4/ui/carousel';
import { Dialog, DialogContent, DialogTitle } from '@/registry/new-york-v4/ui/dialog';

const carouselArrow = 'shadow-sm dark:bg-card dark:hover:bg-accent dark:disabled:text-muted-foreground dark:disabled:opacity-90';
const previewArrow = 'size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground sm:size-10';

type ScreenshotProps = {
    name: string;
    appId: string;
    sha256: string;
    images: string[];
    mediaLoading: boolean;
};

export function AppScreenshots({ name, appId, sha256, images, mediaLoading }: ScreenshotProps) {
    const bridge = useAppsClient();
    const access = useCurrentOrganizationAccess();
    const screenshots = useQueries({
        queries: images.map((url, index) => ({
            queryKey: ['app-screenshot', access.data?.organizationId, access.data?.userId, appId, sha256, url],
            queryFn: () => bridge!.catalogScreenshot({ appId, sha256, index, url }),
            enabled: Boolean(bridge && access.isSuccess),
            staleTime: Infinity,
            gcTime: 5 * 60_000,
            networkMode: 'always' as const,
            retry: false,
        })),
    });
    const t = useTranslations('AppCenter');
    const [api, setApi] = useState<CarouselApi>();
    const [preview, setPreview] = useState<string | null>(null);
    const [decoded, setDecoded] = useState<Record<string, 'ready' | 'failed'>>({});
    const trigger = useRef<HTMLButtonElement | null>(null);
    const title = useRef<HTMLHeadingElement>(null);
    const available = screenshots.flatMap(({ data }, i) => (data && decoded[images[i]] === 'ready' ? [{ url: images[i], src: data }] : []));
    const current = Math.max(
        0,
        available.findIndex(image => image.url === preview),
    );
    const multiple = images.length > 1;
    const label = (i: number, count: number) => t('preview', { name }) + ' · ' + (i + 1) + ' / ' + count;

    function move(step: -1 | 1) {
        const next = current + step;
        if (next < 0 || next >= available.length) return;
        // Keep arrow keys working when the focused button becomes disabled.
        if (next === 0 || next === available.length - 1) title.current?.focus({ preventScroll: true });
        setPreview(available[next].url);
    }

    useEffect(() => {
        if (!api || !multiple) return;
        const viewport = api.rootNode();
        let distance = 0;
        let last = 0;
        function onWheel(event: WheelEvent) {
            if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
            event.preventDefault();
            if (event.timeStamp - last > 150 || distance * event.deltaX < 0) distance = 0;
            last = event.timeStamp;
            distance += event.deltaX;
            if (Math.abs(distance) >= 60) {
                if (distance > 0) api?.scrollNext();
                else api?.scrollPrev();
                distance = 0;
            }
        }
        viewport.addEventListener('wheel', onWheel, { passive: false });
        return () => viewport.removeEventListener('wheel', onWheel);
    }, [api, multiple]);

    return (
        <section className="@container min-w-0 space-y-3">
            <h2 className="text-lg font-semibold">{t('screenshots')}</h2>
            <Carousel setApi={setApi} opts={{ align: 'start' }} aria-label={t('screenshots')} data-testid="app-screenshots">
                <CarouselContent className="items-start touch-pan-y">
                    {/* Reserve the same frame before the media index arrives and while each image decodes. */}
                    {(images.length ? images : [null]).map((url, i) => {
                        const query = screenshots[i];
                        const failed = url && (query.isError || decoded[url] === 'failed');
                        const ready = url && query.data && decoded[url] === 'ready';
                        const loading = url ? !ready && !failed : mediaLoading;
                        const Placeholder = failed ? ImageOff : ImageIcon;
                        return (
                            <CarouselItem key={url ?? 'empty'} className="basis-full @2xl:basis-1/2 @6xl:basis-[40%]">
                                <button
                                    type="button"
                                    data-testid={url ? `app-screenshot-${i}` : undefined}
                                    disabled={!ready}
                                    aria-busy={loading}
                                    className="relative block aspect-[25/16] max-h-[min(45dvh,420px)] w-full overflow-hidden rounded-xl border bg-muted/30 outline-none transition-colors enabled:cursor-zoom-in enabled:hover:border-primary/60 focus-visible:border-ring"
                                    onClick={event => {
                                        if (!url) return;
                                        trigger.current = event.currentTarget;
                                        setPreview(url);
                                    }}
                                >
                                    {!ready && (
                                        <span
                                            className={`absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground ${loading ? 'bg-muted motion-safe:animate-pulse' : ''}`}
                                        >
                                            <Placeholder className="size-8" strokeWidth={1.5} aria-hidden />
                                            {loading ? <span className="sr-only">{t('loadingPreview')}</span> : t(failed ? 'noPreview' : 'emptyPreview')}
                                        </span>
                                    )}
                                    {url && query.data && !failed && (
                                        <Image
                                            src={query.data}
                                            fill
                                            draggable={false}
                                            referrerPolicy="no-referrer"
                                            alt={label(i, images.length)}
                                            unoptimized
                                            className={ready ? 'object-contain' : 'object-contain opacity-0'}
                                            onLoad={() => setDecoded(previous => ({ ...previous, [url]: 'ready' }))}
                                            onError={() => setDecoded(previous => ({ ...previous, [url]: 'failed' }))}
                                        />
                                    )}
                                </button>
                            </CarouselItem>
                        );
                    })}
                </CarouselContent>
                {multiple && (
                    <>
                        <CarouselPrevious aria-label={t('previousImage')} className={`-left-3 ${carouselArrow} ${images.length === 2 ? '@2xl:hidden' : ''}`} />
                        <CarouselNext aria-label={t('nextImage')} className={`-right-3 ${carouselArrow} ${images.length === 2 ? '@2xl:hidden' : ''}`} />
                    </>
                )}
            </Carousel>
            <Dialog
                open={preview !== null && available.some(image => image.url === preview)}
                onOpenChange={open => {
                    if (!open) setPreview(null);
                }}
            >
                <DialogContent
                    aria-describedby={undefined}
                    closeLabel={t('closePreview')}
                    data-testid="app-preview"
                    data-index={current}
                    className="block max-h-[94dvh] overflow-hidden p-0 sm:max-w-[min(94vw,1400px)]"
                    onOpenAutoFocus={event => {
                        event.preventDefault();
                        title.current?.focus();
                    }}
                    onCloseAutoFocus={event => {
                        event.preventDefault();
                        trigger.current?.focus({ preventScroll: true });
                    }}
                    onKeyDown={event => {
                        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                            event.preventDefault();
                            move(event.key === 'ArrowRight' ? 1 : -1);
                        }
                    }}
                >
                    <div className="flex h-12 items-center justify-between gap-3 border-b pr-14 pl-5">
                        <DialogTitle ref={title} tabIndex={-1} className="truncate text-base outline-none">
                            {name}
                        </DialogTitle>
                        {available.length > 1 && (
                            <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums" aria-live="polite">
                                {current + 1} / {available.length}
                            </span>
                        )}
                    </div>
                    <div className={`flex h-[min(60vw,calc(94dvh-3rem-2px),896px)] items-center ${available.length > 1 ? 'gap-1 px-1 sm:gap-3 sm:px-4' : ''}`}>
                        {available.length > 1 && (
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className={previewArrow}
                                aria-label={t('previousImage')}
                                disabled={current === 0}
                                onClick={() => move(-1)}
                            >
                                <ChevronLeft className="size-5" />
                            </Button>
                        )}
                        {available[current] && (
                            <Image
                                src={available[current].src}
                                alt={label(current, available.length)}
                                referrerPolicy="no-referrer"
                                unoptimized
                                width={1500}
                                height={960}
                                className="block h-full min-w-0 flex-1 object-contain"
                            />
                        )}
                        {available.length > 1 && (
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className={previewArrow}
                                aria-label={t('nextImage')}
                                disabled={current === available.length - 1}
                                onClick={() => move(1)}
                            >
                                <ChevronRight className="size-5" />
                            </Button>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </section>
    );
}
