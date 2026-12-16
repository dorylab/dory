import type { ReactNode } from 'react';

export function SettingsRow({ label, description, children }: { label: ReactNode; description?: string; children: ReactNode }) {
    return (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-[1_1_12rem]">
                <div className="text-sm font-medium">{label}</div>
                {description ? <div className="text-xs text-muted-foreground mt-1">{description}</div> : null}
            </div>
            <div className="min-w-0 max-w-full shrink-0 break-words [&>*]:max-w-full">{children}</div>
        </div>
    );
}
