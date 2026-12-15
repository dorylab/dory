'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/registry/new-york-v4/ui/button';
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, type CarouselApi } from '@/registry/new-york-v4/ui/carousel';
import { Dialog, DialogContent, DialogTitle } from '@/registry/new-york-v4/ui/dialog';

export function AppScreenshots({ name, images }: { name: string; images: string[] }) {
    const t = useTranslations('AppCenter');
    const [api, setApi] = useState<CarouselApi>();
    const [index, setIndex] = useState<number | null>(null);
    const [failed, setFailed] = useState<string[]>([]);
    const trigger = useRef<HTMLButtonElement | null>(null);
    const available = images.filter(url => !failed.includes(url));
    const current = Math.min(index ?? 0, available.length - 1);
    const multiple = available.length > 1;
    const label = (i: number) => t('preview', { name }) + ' · ' + (i + 1) + ' / ' + available.length;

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

    if (!images.length) return null;
    if (!available.length)
        return (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <ImageOff className="size-4" />
                {t('noPreview')}
            </p>
        );

    return (
        <section className="@container min-w-0">
            <Carousel setApi={setApi} opts={{ align: 'start' }} aria-label={t('screenshots')} data-testid="app-screenshots">
                <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">{t('screenshots')}</h2>
                    {multiple && (
                        <div className="flex gap-2">
                            <CarouselPrevious aria-label={t('previousImage')} className="static translate-y-0" />
                            <CarouselNext aria-label={t('nextImage')} className="static translate-y-0" />
                        </div>
                    )}
                </div>
                <CarouselContent className="items-start touch-pan-y">
                    {available.map((url, i) => (
                        <CarouselItem key={url} className={multiple ? 'basis-[90%] @2xl:basis-[49%] @3xl:basis-[43%] @6xl:basis-[40%]' : 'max-w-2xl'}>
                            <button
                                type="button"
                                data-testid={`app-screenshot-${i}`}
                                className="block w-full cursor-zoom-in overflow-hidden rounded-xl border bg-muted/30 outline-none transition-colors hover:border-primary/60 focus-visible:border-ring"
                                onClick={event => {
                                    trigger.current = event.currentTarget;
                                    setIndex(i);
                                }}
                            >
                                <Image
                                    src={url}
                                    width={1240}
                                    height={780}
                                    draggable={false}
                                    referrerPolicy="no-referrer"
                                    alt={label(i)}
                                    unoptimized
                                    className="block h-auto w-full"
                                    onError={() => setFailed(previous => [...previous, url])}
                                />
                            </button>
                        </CarouselItem>
                    ))}
                </CarouselContent>
            </Carousel>
            <Dialog
                open={index !== null}
                onOpenChange={open => {
                    if (!open) setIndex(null);
                }}
            >
                <DialogContent
                    aria-describedby={undefined}
                    closeLabel={t('closePreview')}
                    data-testid="app-preview"
                    data-index={current}
                    className="block max-h-[94dvh] overflow-hidden p-0 sm:max-w-[min(94vw,1400px)]"
                    onCloseAutoFocus={event => {
                        event.preventDefault();
                        trigger.current?.focus({ preventScroll: true });
                    }}
                    onKeyDown={event => {
                        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                            event.preventDefault();
                            setIndex(Math.min(available.length - 1, Math.max(0, current + (event.key === 'ArrowRight' ? 1 : -1))));
                        }
                    }}
                >
                    <div className="flex h-14 items-center justify-between gap-3 border-b pr-14 pl-5">
                        <DialogTitle className="truncate text-base">{name}</DialogTitle>
                        <div className="flex items-center gap-3">
                            {multiple && (
                                <Button variant="ghost" size="icon-sm" aria-label={t('previousImage')} disabled={!current} onClick={() => setIndex(current - 1)}>
                                    <ChevronLeft />
                                </Button>
                            )}
                            <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums" aria-live="polite">
                                {current + 1} / {available.length}
                            </span>
                            {multiple && (
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t('nextImage')}
                                    disabled={current === available.length - 1}
                                    onClick={() => setIndex(current + 1)}
                                >
                                    <ChevronRight />
                                </Button>
                            )}
                        </div>
                    </div>
                    <Image
                        src={available[current]}
                        alt={label(current)}
                        referrerPolicy="no-referrer"
                        unoptimized
                        width={1240}
                        height={780}
                        className="block max-h-[calc(94dvh-3.5rem)] w-full object-contain"
                    />
                </DialogContent>
            </Dialog>
        </section>
    );
}
