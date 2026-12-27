'use client';

import { Message as MessageRoot, MessageContent as MessageBody, MessageFooter } from '@/registry/new-york-v4/ui/message';
import { Bubble, BubbleContent } from '@/registry/new-york-v4/ui/bubble';
import { Button } from '@/registry/new-york-v4/ui/button';
import { ButtonGroup, ButtonGroupText } from '@/registry/new-york-v4/ui/button-group';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import { cn } from '@dory/web-utils';
import { DoryPre, doryStreamdownPlugins } from '@/components/ai-elements/dory-streamdown';
import type { UIMessage } from 'ai';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import type { ComponentProps, HTMLAttributes, ReactElement } from 'react';
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import { Streamdown } from 'streamdown';

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
    from: UIMessage['role'];
};

const MessageRole = createContext<UIMessage['role']>('assistant');

export const Message = ({ className, from, children, ...props }: MessageProps) => (
    <MessageRole.Provider value={from}>
        <MessageRoot align={from === 'user' ? 'end' : 'start'} className={cn('group', from === 'user' ? 'is-user ml-auto max-w-[95%]' : 'is-assistant', className)} {...props}>
            <MessageBody>{children}</MessageBody>
        </MessageRoot>
    </MessageRole.Provider>
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({ className, ...props }: MessageContentProps) => {
    const user = useContext(MessageRole) === 'user';
    return (
        <Bubble variant={user ? 'secondary' : 'ghost'} align={user ? 'end' : 'start'} className="max-w-full w-full">
            <BubbleContent className={cn('flex flex-col gap-2 text-foreground', user ? 'px-4 py-3' : 'w-full', className)} {...props} />
        </Bubble>
    );
};

export type MessageActionsProps = ComponentProps<'div'>;

export const MessageActions = ({ className, children, ...props }: MessageActionsProps) => (
    <MessageFooter className={cn('gap-1 px-0', className)} {...props}>
        {children}
    </MessageFooter>
);

export type MessageActionProps = ComponentProps<typeof Button> & {
    tooltip?: string;
    label?: string;
};

export const MessageAction = ({ tooltip, children, label, variant = 'ghost', size = 'icon-sm', ...props }: MessageActionProps) => {
    const button = (
        <Button size={size} type="button" variant={variant} {...props}>
            {children}
            <span className="sr-only">{label || tooltip}</span>
        </Button>
    );

    if (tooltip) {
        return (
            <TooltipProvider>
                <Tooltip>
                    <TooltipTrigger asChild>{button}</TooltipTrigger>
                    <TooltipContent>
                        <p>{tooltip}</p>
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
        );
    }

    return button;
};

interface MessageBranchContextType {
    currentBranch: number;
    totalBranches: number;
    goToPrevious: () => void;
    goToNext: () => void;
    branches: ReactElement[];
    setBranches: (branches: ReactElement[]) => void;
}

const MessageBranchContext = createContext<MessageBranchContextType | null>(null);

const useMessageBranch = () => {
    const context = useContext(MessageBranchContext);

    if (!context) {
        throw new Error('MessageBranch components must be used within MessageBranch');
    }

    return context;
};

export type MessageBranchProps = HTMLAttributes<HTMLDivElement> & {
    defaultBranch?: number;
    onBranchChange?: (branchIndex: number) => void;
};

export const MessageBranch = ({ defaultBranch = 0, onBranchChange, className, ...props }: MessageBranchProps) => {
    const [currentBranch, setCurrentBranch] = useState(defaultBranch);
    const [branches, setBranches] = useState<ReactElement[]>([]);

    const handleBranchChange = (newBranch: number) => {
        setCurrentBranch(newBranch);
        onBranchChange?.(newBranch);
    };

    const goToPrevious = () => {
        const newBranch = currentBranch > 0 ? currentBranch - 1 : branches.length - 1;
        handleBranchChange(newBranch);
    };

    const goToNext = () => {
        const newBranch = currentBranch < branches.length - 1 ? currentBranch + 1 : 0;
        handleBranchChange(newBranch);
    };

    const contextValue: MessageBranchContextType = {
        currentBranch,
        totalBranches: branches.length,
        goToPrevious,
        goToNext,
        branches,
        setBranches,
    };

    return (
        <MessageBranchContext.Provider value={contextValue}>
            <div className={cn('grid w-full gap-2 [&>div]:pb-0', className)} {...props} />
        </MessageBranchContext.Provider>
    );
};

export type MessageBranchContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageBranchContent = ({ children, ...props }: MessageBranchContentProps) => {
    const { currentBranch, setBranches, branches } = useMessageBranch();
    const childrenArray = useMemo(() => (Array.isArray(children) ? children : [children]), [children]);

    // Use useEffect to update branches when they change
    useEffect(() => {
        const branchesChanged = branches.length !== childrenArray.length || branches.some((branch, index) => branch !== childrenArray[index]);

        if (branchesChanged) {
            setBranches(childrenArray);
        }
    }, [childrenArray, branches, setBranches]);

    return childrenArray.map((branch, index) => (
        <div className={cn('grid gap-2 overflow-hidden [&>div]:pb-0', index === currentBranch ? 'block' : 'hidden')} key={branch.key} {...props}>
            {branch}
        </div>
    ));
};

export type MessageBranchSelectorProps = HTMLAttributes<HTMLDivElement> & {
    from: UIMessage['role'];
};

export const MessageBranchSelector = ({ className, from, ...props }: MessageBranchSelectorProps) => {
    const { totalBranches } = useMessageBranch();

    // Don't render if there's only one branch
    if (totalBranches <= 1) {
        return null;
    }

    return (
        <ButtonGroup className={cn('[&>*:not(:first-child)]:rounded-l-md [&>*:not(:last-child)]:rounded-r-md', className)} data-from={from} orientation="horizontal" {...props} />
    );
};

export type MessageBranchPreviousProps = ComponentProps<typeof Button>;

export const MessageBranchPrevious = ({ children, ...props }: MessageBranchPreviousProps) => {
    const { goToPrevious, totalBranches } = useMessageBranch();

    return (
        <Button aria-label="Previous branch" disabled={totalBranches <= 1} onClick={goToPrevious} size="icon-sm" type="button" variant="ghost" {...props}>
            {children ?? <ChevronLeftIcon size={14} />}
        </Button>
    );
};

export type MessageBranchNextProps = ComponentProps<typeof Button>;

export const MessageBranchNext = ({ children, ...props }: MessageBranchNextProps) => {
    const { goToNext, totalBranches } = useMessageBranch();

    return (
        <Button aria-label="Next branch" disabled={totalBranches <= 1} onClick={goToNext} size="icon-sm" type="button" variant="ghost" {...props}>
            {children ?? <ChevronRightIcon size={14} />}
        </Button>
    );
};

export type MessageBranchPageProps = HTMLAttributes<HTMLSpanElement>;

export const MessageBranchPage = ({ className, ...props }: MessageBranchPageProps) => {
    const { currentBranch, totalBranches } = useMessageBranch();

    return (
        <ButtonGroupText className={cn('border-none bg-transparent text-muted-foreground shadow-none', className)} {...props}>
            {currentBranch + 1} of {totalBranches}
        </ButtonGroupText>
    );
};

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

export const MessageResponse = memo(
    ({ className, components, ...props }: MessageResponseProps) => (
        <Streamdown
            className={cn('size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}
            plugins={doryStreamdownPlugins}
            components={{ pre: DoryPre, ...components }}
            {...props}
        />
    ),
    (prevProps, nextProps) => prevProps.children === nextProps.children,
);

MessageResponse.displayName = 'MessageResponse';

export type MessageToolbarProps = ComponentProps<'div'>;

export const MessageToolbar = ({ className, children, ...props }: MessageToolbarProps) => (
    <div className={cn('mt-4 flex w-full items-center justify-between gap-4', className)} {...props}>
        {children}
    </div>
);
