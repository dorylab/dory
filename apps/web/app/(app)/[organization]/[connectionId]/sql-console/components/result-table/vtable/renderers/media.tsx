/* eslint-disable @next/next/no-img-element -- Result bytes and user-approved links must load directly in the browser, without an image proxy. */
import { useEffect, useRef, useState } from 'react';
import { Download, FileDigit, ImageIcon, Music, Pause, Play, Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/registry/new-york-v4/ui/hover-card';
import { formatBytes } from '../../utils/format';
import { decodeBytes, inlineLimit, type FileCell } from './model';

type Props = { file: FileCell; name: string; open?: () => void };
const icons = { image: ImageIcon, video: Video, audio: Music, binary: FileDigit };

function blobUrl(file: FileCell) {
    if ('url' in file.source) return file.source.url;
    const bytes = decodeBytes(file.source.data);
    return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.mime }));
}

function DownloadFile({ file, name }: Props) {
    const t = useTranslations('SqlConsole.VTable.Display');
    const filename = name + '.' + file.extension;
    if ('url' in file.source)
        return (
            <a download={filename} target="_blank" rel="noopener noreferrer" href={file.source.url} title={t('Download')} aria-label={t('Download')}>
                <Download size={15} />
            </a>
        );
    return (
        <button
            type="button"
            className="shrink-0 p-1 hover:text-primary"
            title={t('Download')}
            aria-label={t('Download')}
            onClick={() => {
                const anchor = document.createElement('a');
                anchor.href = blobUrl(file);
                anchor.download = filename;
                anchor.click();
                setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
            }}
        >
            <Download size={15} />
        </button>
    );
}

function AudioBar({ src, fail }: { src: string; fail: () => void }) {
    const ref = useRef<HTMLAudioElement>(null);
    const [playing, setPlaying] = useState(false);
    const [progress, setProgress] = useState(0);
    const t = useTranslations('SqlConsole.VTable.Display');
    return (
        <>
            <audio
                ref={ref}
                src={src}
                preload="none"
                onError={fail}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onTimeUpdate={e => {
                    const a = e.currentTarget;
                    setProgress(a.duration ? a.currentTime / a.duration : 0);
                }}
            />
            <button
                type="button"
                aria-label={playing ? t('Pause') : t('Play')}
                className="shrink-0 text-primary"
                onClick={() => {
                    const a = ref.current;
                    if (a?.paused) void a.play().catch(fail);
                    else a?.pause();
                }}
            >
                {playing ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <input
                type="range"
                className="h-1 min-w-0 flex-1 accent-primary"
                aria-label={t('Seek')}
                min={0}
                max={1}
                step={0.001}
                value={progress}
                onChange={e => {
                    const a = ref.current;
                    if (a?.duration) a.currentTime = a.duration * Number(e.target.value);
                }}
            />
        </>
    );
}

// Virtualized grids keep overscan rows mounted. Decode only media inside the viewport.
export function Media(props: Props) {
    const ref = useRef<HTMLSpanElement>(null);
    const [visible, setVisible] = useState(false);
    const observe = Boolean(props.open && props.file.kind !== 'binary' && 'data' in props.file.source);
    useEffect(() => {
        if (!observe || !ref.current) return;
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, [observe]);
    if (!observe) return <MediaContent {...props} />;
    return (
        <span ref={ref} className="flex h-6 w-full min-w-0 items-center gap-2">
            {visible && <MediaContent {...props} />}
        </span>
    );
}

function MediaContent({ file, name, open }: Props) {
    const t = useTranslations('SqlConsole.VTable.Display');
    const [size, setSize] = useState('');
    const [failed, setFailed] = useState(false);
    const [source, setSource] = useState<{ file: FileCell; src: string }>();
    const external = 'url' in file.source;
    const compact = !!open;
    const lazy = compact && ('url' in file.source || file.source.size > inlineLimit);
    const src = source?.file === file ? source.src : undefined;
    const Icon = icons[file.kind];
    const label = 'url' in file.source ? new URL(file.source.url).hostname : formatBytes(file.source.size);
    useEffect(() => {
        setFailed(false);
        setSize('');
        if (lazy || file.kind === 'binary') return;
        const url = blobUrl(file);
        setSource({ file, src: url });
        return () => {
            if (!external) URL.revokeObjectURL(url);
        };
    }, [file, lazy, external]);
    const fail = () => setFailed(true);
    const info = (
        <span className="min-w-0 truncate text-xs tabular-nums">
            {file.extension.toUpperCase()} · {label}
        </span>
    );
    if (open) {
        if (file.kind === 'audio' && src && !failed)
            return (
                <>
                    <AudioBar src={src} fail={fail} />
                    <button type="button" aria-label={t('Preview')} onClick={open}>
                        <Music size={14} />
                    </button>
                </>
            );
        const action = (
            <button
                type="button"
                onClick={open}
                aria-label={external ? t('Load') : t('Preview')}
                title={external ? t('Load') : undefined}
                className="flex min-w-0 items-center gap-2 hover:text-primary"
            >
                {failed ? (
                    <span className="truncate text-xs">{t('Failed')}</span>
                ) : src && file.kind === 'image' ? (
                    <img alt={name} loading="lazy" src={src} className="h-6 w-9 shrink-0 rounded-sm object-cover" onError={fail} />
                ) : src && file.kind === 'video' ? (
                    <span className="relative shrink-0">
                        <video src={src} className="h-6 w-10 rounded-sm object-cover" muted preload="metadata" playsInline onError={fail} />
                        <Play size={13} className="absolute inset-0 m-auto rounded-full bg-background/80 text-foreground" />
                    </span>
                ) : (
                    <Icon size={15} className="shrink-0 text-muted-foreground" />
                )}
                {info}
            </button>
        );
        if (file.kind === 'image' && src && !failed)
            return (
                <HoverCard openDelay={220}>
                    <HoverCardTrigger asChild>{action}</HoverCardTrigger>
                    <HoverCardContent className="w-auto p-1">
                        <img alt={name} src={src} className="max-h-72 max-w-80 object-contain" />
                    </HoverCardContent>
                </HoverCard>
            );
        return (
            <>
                {action}
                {file.kind === 'binary' && <DownloadFile file={file} name={name} />}
            </>
        );
    }
    return (
        <div className="space-y-3">
            <div className="flex items-center gap-2">
                <Icon size={16} />
                {info}
                <span className="ml-auto text-xs text-muted-foreground">{size}</span>
                <DownloadFile file={file} name={name} />
            </div>
            {failed ? (
                <p role="status" className="text-muted-foreground">
                    {t('Failed')}
                </p>
            ) : (
                src &&
                (file.kind === 'image' ? (
                    <img
                        alt={name}
                        src={src}
                        referrerPolicy="no-referrer"
                        onLoad={e => setSize(e.currentTarget.naturalWidth + ' × ' + e.currentTarget.naturalHeight)}
                        className="mx-auto max-h-[65vh] rounded object-contain"
                        onError={fail}
                    />
                ) : file.kind === 'audio' ? (
                    <audio controls className="w-full" src={src} preload="metadata" onError={fail} />
                ) : (
                    <video controls playsInline className="max-h-[65vh] w-full rounded" src={src} preload="metadata" onError={fail} />
                ))
            )}
            {file.kind === 'binary' && 'data' in file.source && (
                <pre className="whitespace-pre-wrap rounded bg-muted p-3 text-xs leading-5">
                    {Array.from(decodeBytes(file.source.data, 128), b => b.toString(16).padStart(2, '0')).join(' ')}
                    {file.source.size > 128 ? ' …' : ''}
                </pre>
            )}
        </div>
    );
}
