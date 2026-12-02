'use client';

import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/registry/new-york-v4/ui/button';

export function ReleaseAlbumDemo({ src, shouldPlay, onPlaybackChange }: { src: string; shouldPlay: boolean; onPlaybackChange: (play: boolean) => void }) {
    const t = useTranslations('ReleaseAlbum');
    const videoRef = useRef<HTMLVideoElement>(null);
    const [ready, setReady] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [failed, setFailed] = useState(false);
    const videoSrc = shouldPlay || ready ? src : undefined;

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !videoSrc) return;
        if (shouldPlay) void video.play().catch(() => setPlaying(false));
        else video.pause();
    }, [shouldPlay, videoSrc]);

    if (failed) return null;

    return (
        <>
            {/* The adjacent screenshot and slide text describe the silent demonstration. */}
            <video
                ref={videoRef}
                src={videoSrc}
                muted
                loop
                playsInline
                preload="none"
                aria-hidden="true"
                onPlaying={() => {
                    setReady(true);
                    setPlaying(true);
                }}
                onPause={() => setPlaying(false)}
                onError={() => setFailed(true)}
                className={`pointer-events-none absolute inset-0 size-full rounded-md border bg-card object-contain shadow-sm ${ready ? '' : 'invisible'}`}
            />
            <Button
                type="button"
                data-release-album-playback
                variant="outline"
                size="icon-sm"
                aria-label={t(playing ? 'PauseDemo' : 'PlayDemo')}
                title={t(playing ? 'PauseDemo' : 'PlayDemo')}
                className="absolute bottom-2 left-2 rounded-full bg-card shadow-sm"
                onClick={() => {
                    const video = videoRef.current;
                    if (!video) return;
                    if (playing) {
                        video.pause();
                        onPlaybackChange(false);
                    } else {
                        onPlaybackChange(true);
                        if (videoSrc) void video.play().catch(() => setPlaying(false));
                    }
                }}
            >
                {playing ? <Pause /> : <Play />}
            </Button>
        </>
    );
}
