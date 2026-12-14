'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';

import { releaseAlbumStorageKey } from './edition';

const ReleaseAlbumDialog = dynamic(() => import('./release-album-dialog'), { ssr: false });
const OpenReleaseAlbum = createContext<((trigger: HTMLElement | null) => void) | null>(null);

export function useOpenReleaseAlbum() {
    return useContext(OpenReleaseAlbum);
}

export function ReleaseAlbumProvider({ userId, children }: { userId?: string; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    const returnFocus = useRef<HTMLElement | null>(null);
    const storageKey = userId ? releaseAlbumStorageKey(userId) : null;
    const show = useCallback((trigger: HTMLElement | null) => {
        returnFocus.current = trigger;
        setOpen(true);
    }, []);

    useEffect(() => {
        if (!storageKey) return;
        try {
            if (localStorage.getItem(storageKey) !== 'seen') show(null);
        } catch {
            // The help menu remains available when browser storage is restricted.
        }
    }, [show, storageKey]);

    function dismiss() {
        if (storageKey) {
            try {
                localStorage.setItem(storageKey, 'seen');
            } catch {
                // Closing the dialog still works in a storage-restricted browser.
            }
        }
        setOpen(false);
    }

    return (
        <OpenReleaseAlbum.Provider value={show}>
            {children}
            {open && <ReleaseAlbumDialog onDismiss={dismiss} returnFocus={returnFocus} />}
        </OpenReleaseAlbum.Provider>
    );
}
