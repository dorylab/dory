'use client';

import { Button } from '@/registry/new-york-v4/ui/button';
import { ButtonGroup, ButtonGroupText } from '@/registry/new-york-v4/ui/button-group';
import { cn } from '@dory/web-utils';
import type { SpeechResult } from 'ai';
import {
    MediaControlBar,
    MediaController,
    MediaDurationDisplay,
    MediaMuteButton,
    MediaPlayButton,
    MediaSeekBackwardButton,
    MediaSeekForwardButton,
    MediaTimeDisplay,
    MediaTimeRange,
    MediaVolumeRange,
} from 'media-chrome/react';
import type { ComponentProps, CSSProperties } from 'react';

export type AudioPlayerProps = Omit<ComponentProps<typeof MediaController>, 'audio'>;

export const AudioPlayer = ({ className, children, style, ...props }: AudioPlayerProps) => (
    <MediaController
        audio
        data-slot="audio-player"
        style={
            {
                '--media-button-icon-width': '1rem',
                '--media-button-icon-height': '1rem',
                '--media-icon-color': 'currentColor',
                '--media-font': 'var(--font-sans)',
                '--media-font-size': '10px',
                '--media-control-background': 'transparent',
                '--media-control-hover-background': 'var(--color-accent)',
                '--media-control-padding': '0',
                '--media-background-color': 'transparent',
                '--media-primary-color': 'var(--color-primary)',
                '--media-secondary-color': 'var(--color-secondary)',
                '--media-text-color': 'var(--color-foreground)',
                '--media-tooltip-background': 'var(--color-background)',
                '--media-range-bar-color': 'var(--color-primary)',
                '--media-tooltip-arrow-display': 'none',
                '--media-tooltip-border-radius': 'var(--radius-md)',
                '--media-preview-time-text-shadow': 'none',
                '--media-preview-time-background': 'var(--color-background)',
                '--media-preview-time-border-radius': 'var(--radius-md)',
                '--media-range-track-background': 'var(--color-secondary)',
                ...style,
            } as CSSProperties
        }
        {...props}
    >
        {children}
    </MediaController>
);

export type AudioPlayerElementProps = Omit<ComponentProps<'audio'>, 'src'> &
    (
        | {
              data: SpeechResult['audio'];
          }
        | {
              src: string;
          }
    );

export const AudioPlayerElement = ({ ...props }: AudioPlayerElementProps) => (
    <audio data-slot="audio-player-element" slot="media" src={'src' in props ? props.src : `data:${props.data.mediaType};base64,${props.data.base64}`} {...props} />
);

export type AudioPlayerControlBarProps = ComponentProps<typeof MediaControlBar>;

export const AudioPlayerControlBar = ({ children, ...props }: AudioPlayerControlBarProps) => (
    <MediaControlBar data-slot="audio-player-control-bar" {...props}>
        <ButtonGroup orientation="horizontal">{children}</ButtonGroup>
    </MediaControlBar>
);

export type AudioPlayerPlayButtonProps = ComponentProps<typeof MediaPlayButton>;

export const AudioPlayerPlayButton = ({ className, ...props }: AudioPlayerPlayButtonProps) => (
    <Button
        nativeButton={false}
        render={<MediaPlayButton className={cn('bg-transparent', className)} data-slot="audio-player-play-button" {...props} />}
        size="icon-sm"
        variant="outline"
    />
);

export type AudioPlayerSeekBackwardButtonProps = ComponentProps<typeof MediaSeekBackwardButton>;

export const AudioPlayerSeekBackwardButton = ({ seekOffset = 10, ...props }: AudioPlayerSeekBackwardButtonProps) => (
    <Button
        nativeButton={false}
        render={<MediaSeekBackwardButton data-slot="audio-player-seek-backward-button" seekOffset={seekOffset} {...props} />}
        size="icon-sm"
        variant="outline"
    />
);

export type AudioPlayerSeekForwardButtonProps = ComponentProps<typeof MediaSeekForwardButton>;

export const AudioPlayerSeekForwardButton = ({ seekOffset = 10, ...props }: AudioPlayerSeekForwardButtonProps) => (
    <Button
        nativeButton={false}
        render={<MediaSeekForwardButton data-slot="audio-player-seek-forward-button" seekOffset={seekOffset} {...props} />}
        size="icon-sm"
        variant="outline"
    />
);

export type AudioPlayerTimeDisplayProps = ComponentProps<typeof MediaTimeDisplay>;

export const AudioPlayerTimeDisplay = ({ className, ...props }: AudioPlayerTimeDisplayProps) => (
    <ButtonGroupText render={<MediaTimeDisplay className={cn('tabular-nums', className)} data-slot="audio-player-time-display" {...props} />} className="bg-transparent" />
);

export type AudioPlayerTimeRangeProps = ComponentProps<typeof MediaTimeRange>;

export const AudioPlayerTimeRange = ({ className, ...props }: AudioPlayerTimeRangeProps) => (
    <ButtonGroupText render={<MediaTimeRange className={cn('', className)} data-slot="audio-player-time-range" {...props} />} className="bg-transparent" />
);

export type AudioPlayerDurationDisplayProps = ComponentProps<typeof MediaDurationDisplay>;

export const AudioPlayerDurationDisplay = ({ className, ...props }: AudioPlayerDurationDisplayProps) => (
    <ButtonGroupText render={<MediaDurationDisplay className={cn('tabular-nums', className)} data-slot="audio-player-duration-display" {...props} />} className="bg-transparent" />
);

export type AudioPlayerMuteButtonProps = ComponentProps<typeof MediaMuteButton>;

export const AudioPlayerMuteButton = ({ className, ...props }: AudioPlayerMuteButtonProps) => (
    <ButtonGroupText render={<MediaMuteButton className={cn('', className)} data-slot="audio-player-mute-button" {...props} />} className="bg-transparent" />
);

export type AudioPlayerVolumeRangeProps = ComponentProps<typeof MediaVolumeRange>;

export const AudioPlayerVolumeRange = ({ className, ...props }: AudioPlayerVolumeRangeProps) => (
    <ButtonGroupText render={<MediaVolumeRange className={cn('', className)} data-slot="audio-player-volume-range" {...props} />} className="bg-transparent" />
);
