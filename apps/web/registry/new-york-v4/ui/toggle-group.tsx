'use client';

import * as React from 'react';
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group';
import { Toggle as TogglePrimitive } from '@base-ui/react/toggle';
import { type VariantProps } from 'class-variance-authority';

import { cn } from '@dory/web-utils';
import { toggleVariants } from '@/registry/new-york-v4/ui/toggle';

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleVariants>>({
    size: 'default',
    variant: 'default',
});

function ToggleGroup<Value extends string>({ className, variant, size, children, ...props }: ToggleGroupPrimitive.Props<Value> & VariantProps<typeof toggleVariants>) {
    return (
        <ToggleGroupPrimitive
            data-slot="toggle-group"
            data-variant={variant}
            data-size={size}
            className={cn('group/toggle-group flex w-fit items-center rounded-md data-vertical:flex-col data-vertical:items-stretch data-[variant=outline]:shadow-xs', className)}
            {...props}
        >
            <ToggleGroupContext.Provider value={{ variant, size }}>{children}</ToggleGroupContext.Provider>
        </ToggleGroupPrimitive>
    );
}

function ToggleGroupItem({ className, children, variant, size, ...props }: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
    const context = React.useContext(ToggleGroupContext);

    return (
        <TogglePrimitive
            data-slot="toggle-group-item"
            data-variant={context.variant || variant}
            data-size={context.size || size}
            className={cn(
                toggleVariants({
                    variant: context.variant || variant,
                    size: context.size || size,
                }),
                'min-w-0 flex-1 shrink-0 rounded-none shadow-none group-data-horizontal/toggle-group:first:rounded-l-md group-data-horizontal/toggle-group:last:rounded-r-md group-data-vertical/toggle-group:first:rounded-t-md group-data-vertical/toggle-group:last:rounded-b-md focus:z-10 focus-visible:z-10 group-data-horizontal/toggle-group:data-[variant=outline]:not-first:border-l-0 group-data-vertical/toggle-group:data-[variant=outline]:not-first:border-t-0',
                className,
            )}
            {...props}
        >
            {children}
        </TogglePrimitive>
    );
}

export { ToggleGroup, ToggleGroupItem };
