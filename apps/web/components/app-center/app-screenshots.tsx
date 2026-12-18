'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/registry/new-york-v4/ui/button';
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, type CarouselApi } from '@/registry/new-york-v4/ui/carousel';
import { Dialog, DialogContent, DialogTitle } from '@/registry/new-york-v4/ui/dialog';

const carouselArrow = 'shadow-sm dark:bg-card dark:hover:bg-accent dark:disabled:text-muted-foreground dark:disabled:opacity-90';
const previewArrow = 'size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground sm:size-10';

export function AppScreenshots({ name, images }: { name: string; images: string[] }) {
    const t = useTranslations('AppCenter');
    const [api, setApi] = useState<CarouselApi>();
    const [index, setIndex] = useState<number | null>(null);
    const [failed, setFailed] = useState<string[]>([]);
    const trigger = useRef<HTMLButtonElement | null>(null);
    const title = useRef<HTMLHeadingElement>(null);
    const available = images.filter(url => !failed.includes(url));
    const current = Math.min(index ?? 0, available.length - 1);
    const multiple = available.length > 1;
    const label = (i: number) => t('preview', { name }) + ' · ' + (i + 1) + ' / ' + available.length;

    function move(step: -1 | 1) {
        const next = current + step;
        if (next < 0 || next >= available.length) return;
        // Keep arrow keys working when the focused button becomes disabled.
        if (next === 0 || next === available.length - 1) title.current?.focus({ preventScroll: true });
        setIndex(next);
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

    if (!images.length) return null;
    if (!available.length)
        return (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <ImageOff className="size-4" />
                {t('noPreview')}
            </p>
        );

    return (
        <section className="@container min-w-0 space-y-3">
            <h2 className="text-lg font-semibold">{t('screenshots')}</h2>
            <Carousel setApi={setApi} opts={{ align: 'start' }} aria-label={t('screenshots')} data-testid="app-screenshots">
                <CarouselContent className="items-start touch-pan-y">
                    {available.map((url, i) => (
                        <CarouselItem key={url} className={multiple ? 'basis-[90%] @2xl:basis-[49%] @3xl:basis-[43%] @6xl:basis-[40%]' : 'max-w-2xl'}>
                            <button
                                type="button"
                                data-testid={`app-screenshot-${i}`}
                                className="relative block aspect-[25/16] max-h-[min(45dvh,420px)] w-full cursor-zoom-in overflow-hidden rounded-xl border bg-muted/30 outline-none transition-colors hover:border-primary/60 focus-visible:border-ring"
                                onClick={event => {
                                    trigger.current = event.currentTarget;
                                    setIndex(i);
                                }}
                            >
                                <Image
                                    src={url}
                                    fill
                                    draggable={false}
                                    referrerPolicy="no-referrer"
                                    alt={label(i)}
                                    unoptimized
                                    className="object-contain"
                                    onError={() => setFailed(previous => [...previous, url])}
                                />
                            </button>
                        </CarouselItem>
                    ))}
                </CarouselContent>
                {multiple && (
                    <>
                        <CarouselPrevious aria-label={t('previousImage')} className={`-left-3 ${carouselArrow}`} />
                        <CarouselNext aria-label={t('nextImage')} className={`-right-3 ${carouselArrow}`} />
                    </>
                )}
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
                        {multiple && (
                            <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums" aria-live="polite">
                                {current + 1} / {available.length}
                            </span>
                        )}
                    </div>
                    <div className={`flex h-[min(60vw,calc(94dvh-3rem-2px),896px)] items-center ${multiple ? 'gap-1 px-1 sm:gap-3 sm:px-4' : ''}`}>
                        {multiple && (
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
                        <Image
                            src={available[current]}
                            alt={label(current)}
                            referrerPolicy="no-referrer"
                            unoptimized
                            width={1500}
                            height={960}
                            className="block h-full min-w-0 flex-1 object-contain"
                        />
                        {multiple && (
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
