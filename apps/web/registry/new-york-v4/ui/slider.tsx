'use client';

import { Slider as SliderPrimitive } from '@base-ui/react/slider';
import { cn } from '@dory/web-utils';

function Slider<Value extends number | readonly number[]>({ className, defaultValue, value, min = 0, max = 100, ...props }: SliderPrimitive.Root.Props<Value>) {
    const values = value ?? defaultValue;
    const thumbCount = Array.isArray(values) ? values.length : 1;
    return (
        <SliderPrimitive.Root
            className={cn('data-horizontal:w-full data-vertical:h-full', className)}
            data-slot="slider"
            defaultValue={defaultValue}
            value={value}
            min={min}
            max={max}
            thumbAlignment="edge"
            {...props}
        >
            <SliderPrimitive.Control className="relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-44 data-vertical:w-auto data-vertical:flex-col">
                <SliderPrimitive.Track
                    data-slot="slider-track"
                    className="bg-muted relative grow overflow-hidden rounded-full data-horizontal:h-1.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-1.5"
                >
                    <SliderPrimitive.Indicator data-slot="slider-range" className="bg-primary data-horizontal:h-full data-vertical:w-full" />
                </SliderPrimitive.Track>
                {Array.from({ length: thumbCount }, (_, index) => (
                    <SliderPrimitive.Thumb
                        data-slot="slider-thumb"
                        key={index}
                        index={index}
                        className="border-primary bg-background ring-ring/50 block size-4 shrink-0 rounded-full border shadow-sm transition-[color,box-shadow] hover:ring-4 has-focus-visible:ring-4 data-disabled:pointer-events-none data-disabled:opacity-50"
                    />
                ))}
            </SliderPrimitive.Control>
        </SliderPrimitive.Root>
    );
}

export { Slider };
