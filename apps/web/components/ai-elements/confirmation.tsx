'use client';

import { Item, ItemActions, ItemTitle } from '@/registry/new-york-v4/ui/item';
import { Button } from '@/registry/new-york-v4/ui/button';
import { cn } from '@dory/web-utils';
import type { ToolUIPart } from 'ai';
import { type ComponentProps, createContext, type ReactNode, useContext } from 'react';

type ToolUIPartApproval = ToolUIPart['approval'];

interface ConfirmationContextValue {
    approval: ToolUIPartApproval;
    state: ToolUIPart['state'];
}

const ConfirmationContext = createContext<ConfirmationContextValue | null>(null);

const useConfirmation = () => {
    const context = useContext(ConfirmationContext);

    if (!context) {
        throw new Error('Confirmation components must be used within Confirmation');
    }

    return context;
};

export type ConfirmationProps = ComponentProps<'div'> & {
    approval?: ToolUIPartApproval;
    state: ToolUIPart['state'];
};

export const Confirmation = ({ className, approval, state, ...props }: ConfirmationProps) => {
    if (!approval || state === 'input-streaming' || state === 'input-available') {
        return null;
    }

    return (
        <ConfirmationContext.Provider value={{ approval, state }}>
            <Item
                variant="outline"
                size="sm"
                role="alert"
                className={cn('w-full min-w-0 flex-col flex-nowrap items-stretch gap-2 bg-card text-card-foreground', className)}
                {...props}
            />
        </ConfirmationContext.Provider>
    );
};

export type ConfirmationTitleProps = ComponentProps<typeof ItemTitle>;

export const ConfirmationTitle = ({ className, ...props }: ConfirmationTitleProps) => <ItemTitle className={cn('max-w-full wrap-anywhere', className)} {...props} />;

export interface ConfirmationRequestProps {
    children?: ReactNode;
}

export const ConfirmationRequest = ({ children }: ConfirmationRequestProps) => {
    const { state } = useConfirmation();

    return state === 'approval-requested' ? children : null;
};

export interface ConfirmationAcceptedProps {
    children?: ReactNode;
}

export const ConfirmationAccepted = ({ children }: ConfirmationAcceptedProps) => {
    const { approval, state } = useConfirmation();

    return approval?.approved === true && state !== 'approval-requested' ? children : null;
};

export interface ConfirmationRejectedProps {
    children?: ReactNode;
}

export const ConfirmationRejected = ({ children }: ConfirmationRejectedProps) => {
    const { approval, state } = useConfirmation();

    return approval?.approved === false && state !== 'approval-requested' ? children : null;
};

export type ConfirmationActionsProps = ComponentProps<'div'>;

export const ConfirmationActions = ({ className, ...props }: ConfirmationActionsProps) => {
    const { state } = useConfirmation();
    if (state !== 'approval-requested') return null;

    return <ItemActions className={cn('flex-wrap justify-end self-end', className)} {...props} />;
};

export type ConfirmationActionProps = ComponentProps<typeof Button>;

export const ConfirmationAction = (props: ConfirmationActionProps) => <Button className="h-8 px-3 text-sm" type="button" {...props} />;
