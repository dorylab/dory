'use client';

import * as React from 'react';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { cva } from 'class-variance-authority';

import { cn } from '@dory/web-utils';

// Base UI resolves the closed trigger's label from items. Derive it once from
// the declared options so grouped and localized JSX labels need no duplicate map.
function selectItems(children: React.ReactNode) {
    const options: { value: unknown; label: React.ReactNode }[] = [];
    function visit(nodes: React.ReactNode) {
        React.Children.forEach(nodes, child => {
            if (!React.isValidElement<{ value?: unknown; children?: React.ReactNode }>(child)) return;
            if (child.type === SelectItem) {
                options.push({ value: child.props.value, label: child.props.children });
            } else if (child.type === SelectContent || child.type === SelectGroup || child.type === React.Fragment) {
                visit(child.props.children);
            }
        });
    }
    visit(children);
    return options;
}

function Select<Value = string, Multiple extends boolean | undefined = false>({ items, children, ...props }: SelectPrimitive.Root.Props<Value, Multiple>) {
    return (
        <SelectPrimitive.Root items={items ?? selectItems(children)} {...props}>
            {children}
        </SelectPrimitive.Root>
    );
}

function SelectGroup({ ...props }: React.ComponentProps<typeof SelectPrimitive.Group>) {
    return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}

function SelectValue({ ...props }: React.ComponentProps<typeof SelectPrimitive.Value>) {
    return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

const selectTriggerVariants = cva(
    "border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 hover:border-ring/50 data-popup-open:border-ring flex w-fit cursor-pointer items-center justify-between gap-2 rounded-md border bg-transparent whitespace-nowrap shadow-xs transition-[color,background-color,border-color,box-shadow] duration-150 outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    {
        variants: {
            size: {
                default: 'h-9 px-3 py-2 text-sm',
                sm: 'h-8 px-3 py-2 text-sm',
                control: 'h-7 min-h-7 px-2 text-[11px] leading-none',
            },
        },
        defaultVariants: {
            size: 'default',
        },
    },
);

function SelectTrigger({
    className,
    size = 'default',
    children,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
    size?: 'sm' | 'default' | 'control';
}) {
    return (
        <SelectPrimitive.Trigger data-slot="select-trigger" data-size={size} className={cn(selectTriggerVariants({ size }), className)} {...props}>
            {children}
            <SelectPrimitive.Icon className="pointer-events-none inline-flex">
                <ChevronDownIcon className="size-4 opacity-50" />
            </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
    );
}

function SelectContent({
    className,
    children,
    side = 'bottom',
    sideOffset = 4,
    align = 'center',
    alignOffset,
    collisionPadding,
    alignItemWithTrigger = false,
    positionerClassName,
    ...props
}: SelectPrimitive.Popup.Props &
    Pick<SelectPrimitive.Positioner.Props, 'side' | 'sideOffset' | 'align' | 'alignOffset' | 'collisionPadding' | 'alignItemWithTrigger'> & {
        positionerClassName?: string;
    }) {
    return (
        <SelectPrimitive.Portal>
            <SelectPrimitive.Positioner
                side={side}
                sideOffset={sideOffset}
                align={align}
                alignOffset={alignOffset}
                collisionPadding={collisionPadding}
                alignItemWithTrigger={alignItemWithTrigger}
                className={cn('isolate z-50', positionerClassName)}
            >
                <SelectPrimitive.Popup
                    data-slot="select-content"
                    className={cn(
                        'bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 relative max-h-(--available-height) min-w-[max(8rem,var(--anchor-width))] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg border shadow-md duration-100 outline-none',
                        className,
                    )}
                    {...props}
                >
                    <SelectScrollUpButton />
                    <SelectPrimitive.List className="scroll-my-1 p-1">{children}</SelectPrimitive.List>
                    <SelectScrollDownButton />
                </SelectPrimitive.Popup>
            </SelectPrimitive.Positioner>
        </SelectPrimitive.Portal>
    );
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.GroupLabel>) {
    return <SelectPrimitive.GroupLabel data-slot="select-label" className={cn('text-muted-foreground px-2 py-1.5 text-xs', className)} {...props} />;
}

function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
    return (
        <SelectPrimitive.Item
            data-slot="select-item"
            className={cn(
                "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex w-full cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-disabled:cursor-not-allowed data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
                className,
            )}
            {...props}
        >
            <SelectPrimitive.ItemText className="flex min-w-0 flex-1 items-center gap-2">{children}</SelectPrimitive.ItemText>
            <SelectPrimitive.ItemIndicator data-slot="select-item-indicator" className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center">
                <CheckIcon className="size-4" />
            </SelectPrimitive.ItemIndicator>
        </SelectPrimitive.Item>
    );
}

function SelectSeparator({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Separator>) {
    return <SelectPrimitive.Separator data-slot="select-separator" className={cn('bg-border pointer-events-none -mx-1 my-1 h-px', className)} {...props} />;
}

function SelectScrollUpButton({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
    return (
        <SelectPrimitive.ScrollUpArrow
            data-slot="select-scroll-up-button"
            className={cn('top-0 z-10 flex w-full cursor-pointer items-center justify-center bg-popover py-1 disabled:cursor-not-allowed', className)}
            {...props}
        >
            <ChevronUpIcon className="size-4" />
        </SelectPrimitive.ScrollUpArrow>
    );
}

function SelectScrollDownButton({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
    return (
        <SelectPrimitive.ScrollDownArrow
            data-slot="select-scroll-down-button"
            className={cn('bottom-0 z-10 flex w-full cursor-pointer items-center justify-center bg-popover py-1 disabled:cursor-not-allowed', className)}
            {...props}
        >
            <ChevronDownIcon className="size-4" />
        </SelectPrimitive.ScrollDownArrow>
    );
}

export {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectScrollDownButton,
    SelectScrollUpButton,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
    selectTriggerVariants,
};
