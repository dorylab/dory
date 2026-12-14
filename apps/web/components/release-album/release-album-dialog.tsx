'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import Image from 'next/image';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/registry/new-york-v4/ui/button';
import { Carousel, CarouselContent, CarouselItem, type CarouselApi } from '@/registry/new-york-v4/ui/carousel';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { releaseAlbum } from './edition';
import { ReleaseAlbumDemo } from './release-album-demo';

const { slides } = releaseAlbum;
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const options = { loop: false, breakpoints: { [reducedMotionQuery]: { duration: 0 } } };

function subscribeToReducedMotion(onChange: () => void) {
    const media = window.matchMedia(reducedMotionQuery);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
}

const getReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;
const getServerReducedMotion = () => true;

export default function ReleaseAlbumDialog({ onDismiss, returnFocus }: { onDismiss: () => void; returnFocus: RefObject<HTMLElement | null> }) {
    const t = useTranslations('ReleaseAlbum');
    const [api, setApi] = useState<CarouselApi>();
    const [index, setIndex] = useState(0);
    const [playbackOverride, setPlaybackOverride] = useState<boolean>();
    const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, getReducedMotion, getServerReducedMotion);
    const primary = useRef<HTMLButtonElement>(null);
    const last = index === slides.length - 1;

    useEffect(() => {
        if (!api) return;
        const sync = () => setIndex(api.selectedScrollSnap());
        const onSelect = () => {
            if (document.activeElement?.hasAttribute('data-release-album-playback')) primary.current?.focus();
            sync();
        };
        sync();
        api.on('select', onSelect).on('reInit', sync);
        return () => {
            api.off('select', onSelect).off('reInit', sync);
        };
    }, [api]);

    return (
        <Dialog
            open
            onOpenChange={value => {
                if (!value) onDismiss();
            }}
        >
            <DialogContent
                data-testid="release-album"
                aria-describedby={undefined}
                showCloseButton={false}
                className="block max-h-[calc(100dvh-1.5rem)] overflow-hidden rounded-xl p-0 sm:max-w-[720px] motion-reduce:animate-none"
                onOpenAutoFocus={event => {
                    event.preventDefault();
                    if (!returnFocus.current && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
                        returnFocus.current = document.activeElement;
                    }
                    primary.current?.focus();
                }}
                onCloseAutoFocus={event => {
                    event.preventDefault();
                    const target = returnFocus.current;
                    (target?.isConnected ? target : document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]'))?.focus({ preventScroll: true });
                }}
            >
                <DialogTitle className="sr-only">{t('Label')}</DialogTitle>
                <Carousel setApi={setApi} opts={options} aria-label={t('Label')} className="flex max-h-[calc(100dvh-1.5rem-2px)] flex-col">
                    <div className="min-h-0 overflow-y-auto">
                        <CarouselContent className="ml-0 touch-pan-y">
                            {slides.map(({ message, screenshot, compactScreenshot, demo }, i) => (
                                <CarouselItem key={message} aria-hidden={i !== index} className="pl-0">
                                    <div className="flex aspect-[1.24] sm:aspect-[1.8] items-center justify-center border-b bg-linear-to-br from-accent via-muted to-primary/10 px-3 py-3 sm:px-6 sm:py-5">
                                        <div className="relative size-full">
                                            <picture className="flex size-full items-center justify-center">
                                                <source media="(max-width: 639px)" srcSet={compactScreenshot} />
                                                <Image
                                                    src={screenshot}
                                                    alt={t(`${message}.Image`)}
                                                    width={1440}
                                                    height={760}
                                                    unoptimized
                                                    loading="eager"
                                                    draggable={false}
                                                    className="max-h-full w-full rounded-md border bg-background object-contain shadow-sm"
                                                />
                                            </picture>
                                            {i === index && <ReleaseAlbumDemo src={demo} shouldPlay={playbackOverride ?? !reducedMotion} onPlaybackChange={setPlaybackOverride} />}
                                        </div>
                                    </div>
                                    <div className="px-5 pt-5 pb-3 sm:px-8 sm:pt-6 sm:pb-5">
                                        <h2 className="text-xl leading-tight font-semibold tracking-tight text-foreground sm:text-2xl">{t(`${message}.Title`)}</h2>
                                        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground sm:text-base">{t(`${message}.Body`)}</p>
                                    </div>
                                </CarouselItem>
                            ))}
                        </CarouselContent>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t px-4 py-3 sm:px-8 sm:py-4">
                        <div className="flex items-center gap-2">
                            <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite" aria-atomic="true">
                                {index + 1} / {slides.length}
                            </span>
                            <div className="flex">
                                {slides.map(({ message }, i) => (
                                    <button
                                        key={message}
                                        type="button"
                                        aria-label={t('GoTo', { page: i + 1 })}
                                        aria-current={i === index ? 'step' : undefined}
                                        onClick={() => api?.scrollTo(i)}
                                        className="group grid size-6 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                    >
                                        <span
                                            className={
                                                i === index ? 'h-1.5 w-3 rounded-full bg-primary' : 'size-1.5 rounded-full bg-muted-foreground/45 group-hover:bg-muted-foreground'
                                            }
                                        />
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="ml-auto flex items-center gap-1">
                            <Button type="button" variant="ghost" size="sm" aria-label={t('Previous')} disabled={index === 0} onClick={() => api?.scrollPrev()}>
                                <ArrowLeft />
                                <span className="hidden sm:inline">{t('Previous')}</span>
                            </Button>
                            <Button ref={primary} type="button" size="sm" onClick={() => (last ? onDismiss() : api?.scrollNext())}>
                                {last ? t('Start') : t('Next')}
                                <ArrowRight />
                            </Button>
                        </div>
                    </div>
                    <DialogClose asChild>
                        <Button variant="outline" size="icon" aria-label={t('Close')} className="absolute top-2 right-2 size-8 rounded-full bg-card shadow-sm">
                            <X />
                        </Button>
                    </DialogClose>
                </Carousel>
            </DialogContent>
        </Dialog>
    );
}
