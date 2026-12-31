'use client';

import { useMemoryClient, useMemoryDocument } from '@/components/knowledge/memory-client';
import { MemoryDialog } from '@/components/knowledge/memory-dialog';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { supportsSchemaComparison } from '@dory/schema-compare';
import { ConnectionCheckStatus, ConnectionListItem } from '@dory/shared/types/connections';
import { ArrowRightLeft, History, GitCompareArrows, SquareCode, BrainCircuit, Copy, Edit2, EllipsisVertical, FolderOpen, Server, Trash2, User } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { migrationDialect } from '@/lib/migration/dialect';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/registry/new-york-v4/ui/context-menu';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { DataSourceCard } from '@/components/data-source/data-source-card';
import { OverflowTooltip } from '@/components/overflow-tooltip';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/registry/new-york-v4/ui/tooltip';
import { useHasMounted } from '@/hooks/use-has-mounted';
import { getConnectionLocationLabel } from '@/lib/connection/display';
import { AddDataSourceToKnowledgeModelDialog } from '@/components/knowledge/add-data-source-dialog';

import { useOrganizationPermissions } from '../../components/organization-context';
import { serializeToolSource } from '../tool-source';
import { DatabaseTypeIcon, getDatabaseTypeMeta } from './database-type-icon';
import { fileFormats, matchesFormat } from './file-formats';
import { FileTypeIcon, getFileTypeLabel } from './file-type-icon';
import { getConnectionEnvironmentOption } from '../constants';

type Props = {
    connectionItem: ConnectionListItem;
    id: string;
    connectLoading?: boolean;
    errorMessage?: string | null;
    onEdit: (connection: ConnectionListItem) => void;
    onConnect: (connection: ConnectionListItem, navigateToConsole?: boolean) => void;
    onDuplicateRequest?: (connection: ConnectionListItem) => void;
    onDeleteRequest?: (connection: ConnectionListItem) => void;
};

function parseConnectionOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
    return {};
}

function getLocalFilesMeta(connection: ConnectionListItem['connection']) {
    if (connection.type !== 'duckdb') return null;
    const options = parseConnectionOptions(connection.options);
    if (options.managedBy !== 'local-files' || options.mode !== 'localFilesDataset') return null;

    const sourcePath = typeof options.sourcePath === 'string' ? options.sourcePath : null;
    const filename = typeof options.uploadName === 'string' ? options.uploadName : sourcePath;
    const sourceType = (filename && fileFormats.find(format => matchesFormat(format, filename))?.id) || (typeof options.sourceType === 'string' ? options.sourceType : null);
    return {
        fileCount: typeof options.fileCount === 'number' ? options.fileCount : undefined,
        sourceType,
        uploaded: typeof options.uploadRevision === 'string',
        sourcePath,
    };
}

function HistoryItem({ id, Item, open }: { id: string; Item: typeof DropdownMenuItem | typeof ContextMenuItem; open: () => void }) {
    const t = useTranslations('Experience');
    const client = useMemoryClient(id);
    const legacy = useMemoryDocument(client);
    return legacy.isSuccess && legacy.data ? (
        <Item onClick={open}>
            <History />
            {t('history')}
        </Item>
    ) : null;
}

export default function ConnectionCard({ connectionItem, id, connectLoading, errorMessage, onEdit, onConnect, onDuplicateRequest, onDeleteRequest }: Props) {
    const t = useTranslations('Connections');
    const router = useRouter();
    const { organization } = useParams<{ organization: string }>();
    const permissions = useOrganizationPermissions();
    const [memoryOpen, setMemoryOpen] = useState(false);
    const knowledgeT = useTranslations('Knowledge');
    const hasMounted = useHasMounted();
    const [knowledgeDialogOpen, setKnowledgeDialogOpen] = useState(false);

    const connection = connectionItem.connection;
    const localFilesMeta = getLocalFilesMeta(connection);
    const grouped = Boolean(localFilesMeta?.fileCount);
    const locationLabel = localFilesMeta?.fileCount ? t('Files.Count', { count: localFilesMeta.fileCount }) : getConnectionLocationLabel(connection);
    const isLocalFiles = Boolean(localFilesMeta);
    const connectionTypeLabel = isLocalFiles && !grouped ? getFileTypeLabel(localFilesMeta?.sourceType) : getDatabaseTypeMeta(connection.type).label;
    const identityUsername = connectionItem.identities[0]?.username;
    const lastCheckStatus = (connection?.lastCheckStatus ?? 'unknown') as ConnectionCheckStatus;
    const lastCheckError = connection?.lastCheckError;
    const lastCheckAt = connection?.lastCheckAt ? new Date(connection.lastCheckAt) : null;
    const lastCheckLatencyMs = connection?.lastCheckLatencyMs;
    const environmentOption = getConnectionEnvironmentOption(connection.environment);
    const isProdEnvironment = environmentOption?.value === 'prod';

    const derivedStatus: ConnectionCheckStatus = errorMessage ? 'error' : lastCheckStatus;
    const statusDot = derivedStatus === 'error' ? 'bg-red-500' : derivedStatus === 'ok' ? 'bg-emerald-500' : 'bg-muted-foreground/60';

    const statusIndicatorContent = (
        <div className="flex h-9 w-9 items-center justify-center text-xs text-muted-foreground">
            <span className={`h-2 w-2 rounded-full ${statusDot}`} />
            {/* {typeof lastCheckLatencyMs === 'number' && <span className="text-[11px] text-muted-foreground/80">{lastCheckLatencyMs}ms</span>} */}
        </div>
    );

    const tooltipLines = [
        errorMessage ?? lastCheckError,
        hasMounted && lastCheckAt ? t('Last check', { time: lastCheckAt.toLocaleString() }) : null,
        typeof lastCheckLatencyMs === 'number' ? t('Latency', { latency: lastCheckLatencyMs }) : null,
    ].filter(Boolean) as string[];

    const statusIndicator =
        tooltipLines.length > 0 ? (
            <Tooltip>
                <TooltipTrigger render={statusIndicatorContent} />
                <TooltipContent>
                    <div className="space-y-1">
                        {tooltipLines.map(line => (
                            <p key={line} className="max-w-xs break-words text-center text-xs">
                                {line}
                            </p>
                        ))}
                    </div>
                </TooltipContent>
            </Tooltip>
        ) : (
            statusIndicatorContent
        );

    const openTool = (path: 'comparisons/new' | 'migrations') => {
        router.push(serializeToolSource(`/${encodeURIComponent(organization)}/${path}`, { sourceConnectionId: id }));
    };

    function renderActions(Item: typeof DropdownMenuItem | typeof ContextMenuItem, Separator: typeof DropdownMenuSeparator | typeof ContextMenuSeparator) {
        const tool = (label: string, icon: React.ReactNode, supported: boolean, reason: string, select: () => void) => {
            if (supported)
                return (
                    <Item onClick={select}>
                        {icon}
                        {label}
                    </Item>
                );
            // Keep unavailable items focusable so keyboard users can read the reason.
            return (
                <Tooltip>
                    <TooltipTrigger render={<Item aria-disabled="true" className="cursor-not-allowed opacity-50" closeOnClick={false} />}>
                        {icon}
                        {label}
                    </TooltipTrigger>
                    <TooltipContent side="right">{reason}</TooltipContent>
                </Tooltip>
            );
        };
        const compare = permissions?.comparison.read && permissions.comparison.write;
        const migrate = permissions?.sql.write;
        return (
            <>
                {permissions?.sql.read && (
                    <Item disabled={connectLoading} onClick={() => onConnect(connectionItem, true)}>
                        <SquareCode />
                        {t('OpenConsole')}
                    </Item>
                )}
                {(compare || migrate) && (
                    <>
                        {permissions?.sql.read && <Separator />}
                        {compare &&
                            tool(t('CompareWith'), <GitCompareArrows />, supportsSchemaComparison(connection.type), t('CompareUnsupported'), () => openTool('comparisons/new'))}
                        {migrate && tool(t('MigrateTo'), <ArrowRightLeft />, Boolean(migrationDialect(connection.type)), t('MigrationUnsupported'), () => openTool('migrations'))}
                        <Separator />
                    </>
                )}
                {permissions?.data.read && <HistoryItem id={id} Item={Item} open={() => setMemoryOpen(true)} />}
                <Item onClick={() => setKnowledgeDialogOpen(true)}>
                    <BrainCircuit />
                    {knowledgeT('AddToKnowledgeModel')}
                </Item>
                {!grouped && (
                    <Item onClick={() => onEdit(connectionItem)}>
                        <Edit2 />
                        {localFilesMeta?.uploaded ? t('Files.Replace') : t('EditConnection')}
                    </Item>
                )}
                {!isLocalFiles && (
                    <Item onClick={() => onDuplicateRequest?.(connectionItem)}>
                        <Copy />
                        {t('Duplicate')}
                    </Item>
                )}
                <Separator />
                <Item variant="destructive" onClick={() => onDeleteRequest?.(connectionItem)}>
                    <Trash2 />
                    {t('Delete')}
                </Item>
            </>
        );
    }

    return (
        <ContextMenu>
            <ContextMenuTrigger
                render={
                    <DataSourceCard
                        data-testid="connection-card"
                        data-connection-id={id}
                        className="cursor-pointer"
                        onClick={() => {
                            if (!connectLoading) {
                                onConnect(connectionItem, true);
                            }
                        }}
                    />
                }
            >
                <div className="mb-1.5 grid grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center gap-x-1">
                    <div className="flex h-9 w-9 items-center justify-center">
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    isLocalFiles && !grouped ? (
                                        <div className="text-muted-foreground flex h-9 w-9 items-center justify-center">
                                            <FileTypeIcon sourceType={localFilesMeta?.sourceType} />
                                        </div>
                                    ) : (
                                        <div className="flex h-9 w-9 items-center justify-center">
                                            <DatabaseTypeIcon type={connection.type} />
                                        </div>
                                    )
                                }
                            />
                            <TooltipContent>
                                <p>{connectionTypeLabel}</p>
                            </TooltipContent>
                        </Tooltip>
                    </div>
                    <div className="flex min-h-6 min-w-0 items-center gap-2">
                        <OverflowTooltip text={connectionItem?.connection?.name} className="block min-w-0 max-w-full truncate text-base font-medium" />
                        {isProdEnvironment ? (
                            <Badge variant="outline" className="shrink-0 border-red-500/30 bg-red-500/10 px-1.5 text-[10px] font-medium text-red-700 dark:text-red-300">
                                {t(environmentOption.translationKey)}
                            </Badge>
                        ) : null}
                    </div>
                    <div className="flex h-9 w-9 items-center justify-center">
                        {connectLoading ? (
                            <div className="flex h-9 w-9 items-center justify-center text-xs text-muted-foreground">
                                <DelayedLoader variant="inline" className="h-3.5 w-3.5" />
                            </div>
                        ) : (
                            statusIndicator
                        )}
                    </div>
                </div>

                {isLocalFiles ? (
                    <div className="mb-1 grid min-h-6 grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center gap-x-1">
                        <FolderOpen className="mx-auto h-3.5 w-3.5 text-muted-foreground" />
                        <span className="text-muted-foreground text-sm">{localFilesMeta?.uploaded ? t('Files.Imported') : t('Empty.openFiles')}</span>
                    </div>
                ) : (
                    <div className="mb-1 grid min-h-6 grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center gap-x-1">
                        {identityUsername ? (
                            <>
                                <User className="mx-auto h-3.5 w-3.5 text-muted-foreground" />
                                <OverflowTooltip text={identityUsername} className="block min-w-0 max-w-full truncate text-sm text-muted-foreground" />
                            </>
                        ) : null}
                    </div>
                )}

                <div className="grid min-h-6 grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-x-1">
                    <Server className="mx-auto h-3.5 w-3.5 text-muted-foreground" />
                    <OverflowTooltip text={locationLabel} className="block min-w-0 max-w-full truncate text-sm text-muted-foreground" />
                </div>

                <div className="-mb-0.5 mt-2 grid min-h-9 grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center gap-x-1">
                    <div className="flex h-9 w-9 items-center justify-center">
                        {!grouped && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-xs"
                                            className="h-9 w-9 cursor-pointer text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground"
                                            onClick={e => {
                                                e.stopPropagation();
                                                onEdit(connectionItem);
                                            }}
                                            aria-label={t('Edit')}
                                        />
                                    }
                                >
                                    <Edit2 className="h-5 w-5" />
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>{t('Edit')}</p>
                                </TooltipContent>
                            </Tooltip>
                        )}
                    </div>
                    <span aria-hidden="true" />
                    <div className="flex h-9 w-9 items-center justify-center">
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        className="h-9 w-9 cursor-pointer text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground"
                                        onClick={e => {
                                            e.stopPropagation();
                                        }}
                                        aria-label={t('More actions')}
                                    />
                                }
                            >
                                <EllipsisVertical className="h-5 w-5" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" side="bottom" onClick={e => e.stopPropagation()}>
                                {renderActions(DropdownMenuItem, DropdownMenuSeparator)}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <AddDataSourceToKnowledgeModelDialog open={knowledgeDialogOpen} onOpenChange={setKnowledgeDialogOpen} connectionId={id} />
                    </div>
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent>{renderActions(ContextMenuItem, ContextMenuSeparator)}</ContextMenuContent>
            {memoryOpen && <MemoryDialog sources={[{ connectionId: id, name: connection.name }]} close={() => setMemoryOpen(false)} />}
        </ContextMenu>
    );
}
