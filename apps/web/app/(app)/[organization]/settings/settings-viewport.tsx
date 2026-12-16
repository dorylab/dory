'use client';

import { createContext, useContext, useRef, type ReactNode } from 'react';
import { useParams, usePathname, useRouter, useSelectedLayoutSegment } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Maximize2, X } from 'lucide-react';

import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/registry/new-york-v4/ui/dialog';

const SettingsModalContext = createContext(false);

export function useSettingsModal() {
    return useContext(SettingsModalContext);
}

export function SettingsViewport({ children, modal }: { children: ReactNode; modal: ReactNode }) {
    const { organization } = useParams<{ organization: string }>();
    const pathname = usePathname();
    const page = useSelectedLayoutSegment();
    const slot = useSelectedLayoutSegment('settingsModal');
    const router = useRouter();
    const t = useTranslations();
    const trigger = useRef<HTMLElement | null>(null);

    // Next keeps unmatched slots mounted. Only show the slot for its own URL.
    const intercepted = slot && pathname === `/${organization}/settings/${slot}`;
    // Section links from a directly loaded settings page stay in the full-page view.
    if (intercepted && page === 'settings') return modal;

    return (
        <>
            {children}
            {intercepted && (
                <Dialog open onOpenChange={open => !open && router.back()}>
                    <DialogContent
                        aria-describedby={undefined}
                        showCloseButton={false}
                        className="flex h-[min(680px,calc(100dvh-2rem))] w-[min(1080px,calc(100vw-2rem))] min-w-0 gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[1080px]"
                        onOpenAutoFocus={event => {
                            event.preventDefault();
                            trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                            if (event.target instanceof HTMLElement) event.target.focus();
                        }}
                        onCloseAutoFocus={event => {
                            event.preventDefault();
                            trigger.current?.focus({ preventScroll: true });
                        }}
                        onKeyDown={event => {
                            if (event.metaKey || event.ctrlKey) event.stopPropagation();
                        }}
                    >
                        <DialogTitle className="sr-only">{t('DoryUI.Settings.Title')}</DialogTitle>
                        <SettingsModalContext.Provider value>{modal}</SettingsModalContext.Provider>
                        <div className="absolute right-2 top-2.5 z-20 flex items-center gap-0.5 text-muted-foreground md:right-4 md:top-5">
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t('DoryUI.Settings.OpenAsPage')}
                                title={t('DoryUI.Settings.OpenAsPage')}
                                onClick={() => window.location.reload()}
                            >
                                <Maximize2 />
                            </Button>
                            <DialogClose asChild>
                                <Button variant="ghost" size="icon-sm" aria-label={t('Common.close')}>
                                    <X />
                                </Button>
                            </DialogClose>
                        </div>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}
