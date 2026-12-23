import type { ConnectionListItem } from '@dory/shared/types/connections';
import { Check, Grip } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getConnectionLocationLabel } from '@/lib/connection/display';
import { DatabaseTypeIcon } from '../../../connections/components/database-type-icon';

export function WorkspaceIcon() {
    return (
        <span className="grid size-6 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground">
            <Grip className="size-4" />
        </span>
    );
}

export function SourceStatus({ status }: { status: ConnectionListItem['connection']['lastCheckStatus'] }) {
    const t = useTranslations('Connections');
    const color = status === 'ok' ? 'bg-emerald-500' : status === 'error' ? 'bg-red-500' : 'bg-muted-foreground/60';
    return <span className={`size-2 shrink-0 rounded-full ${color}`} role="img" aria-label={t(status === 'ok' ? 'Connected' : status === 'error' ? 'Disconnected' : 'Unknown')} />;
}

type SourceRowProps = {
    type: string;
    icon?: string;
    name: string;
    detail: string;
    status: ConnectionListItem['connection']['lastCheckStatus'];
    active: boolean;
};

export function SourceRow({ type, icon, name, detail, status, active }: SourceRowProps) {
    return (
        <>
            <span className="grid size-6 shrink-0 place-items-center">
                <DatabaseTypeIcon type={type} icon={icon} className="max-h-5 max-w-5" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5 text-left">
                <span className="flex min-w-0 items-center gap-2">
                    <SourceStatus status={status} />
                    <span className="truncate font-medium">{name}</span>
                </span>
                <span title={detail} className="truncate text-xs font-normal text-muted-foreground">
                    {detail}
                </span>
            </span>
            {active && <Check className="size-4 shrink-0" />}
        </>
    );
}

export function ConnectionRow({ connection, active }: { connection: ConnectionListItem['connection']; active: boolean }) {
    const t = useTranslations('Connections');
    return (
        <SourceRow
            type={connection.type}
            name={connection.name || t('Unnamed connection')}
            detail={getConnectionLocationLabel(connection) || t('Unknown host')}
            status={connection.lastCheckStatus}
            active={active}
        />
    );
}
