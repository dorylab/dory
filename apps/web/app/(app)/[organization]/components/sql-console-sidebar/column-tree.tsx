'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Binary, Braces, Brackets, CalendarClock, ChevronRight, CircleHelp, FileJson, Hash, Layers, ListTree, ToggleLeft, Type, ChartSpline } from 'lucide-react';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { executeActionClient } from '@/lib/actions/client';
import { columnKind, isSampledColumn, sampleLimit, structFields, type ColumnField, type ColumnSample } from '@/lib/connection/column-fields';

const icons = {
    number: Hash,
    text: Type,
    boolean: ToggleLeft,
    time: CalendarClock,
    json: FileJson,
    variant: Layers,
    struct: Braces,
    array: Brackets,
    vector: ChartSpline,
    binary: Binary,
    unknown: CircleHelp,
};
export type FieldScope = { organizationId: string; connectionId: string; identityId?: string; database: string; table: string };
type Props = { field: ColumnField; scope?: FieldScope; inferred?: boolean; onInsert?: () => void };

export function ColumnTree({ field, scope, onInsert, inferred = false }: Props) {
    const t = useTranslations('SQLConsoleSidebar');
    const types = useTranslations('SqlConsole.VTable.Display.Types');
    const label = inferred && types.has(field.type) ? types(field.type) : field.type;
    const [open, setOpen] = useState(false);
    const kind = columnKind(field.type);
    const Icon = field.type === 'Mixed' ? ListTree : icons[kind];
    const sampled = !!scope && isSampledColumn(field.type);
    const declared = kind === 'struct';
    const expandable = sampled || declared || !!field.children?.length;
    const Row = expandable || onInsert ? 'button' : 'div';
    return (
        <div className="min-w-0 text-xs text-muted-foreground" data-column-field={field.name}>
            <Row
                className="flex h-6 w-full min-w-0 items-center gap-1.5 rounded pr-2 text-left hover:bg-muted/40 hover:text-foreground"
                title={sampled ? t('Sample hint', { limit: sampleLimit }) : undefined}
                {...(expandable
                    ? { type: 'button' as const, 'aria-expanded': open, onClick: () => setOpen(!open) }
                    : onInsert
                      ? { type: 'button' as const, onClick: onInsert }
                      : {})}
            >
                {expandable ? <ChevronRight aria-hidden size={13} className={open ? 'shrink-0 rotate-90' : 'shrink-0'} /> : <span className="w-[13px] shrink-0" />}
                <Icon aria-hidden size={14} className="shrink-0" />
                <span className="min-w-[4ch] flex-1 truncate" title={field.name}>
                    {field.name}
                </span>
                <Badge variant="outline" className="h-4 min-w-0 max-w-[48%] shrink justify-start overflow-hidden px-1 py-0 text-[11px] text-muted-foreground" title={label}>
                    <span className="truncate">{label}</span>
                </Badge>
            </Row>
            {(sampled || open) && (
                <div className="ml-1.5 border-l pl-1.5">
                    {sampled ? (
                        <SampledFields field={field} scope={scope} open={open} />
                    ) : (
                        <Children inferred={inferred} fields={declared ? structFields(field.type) : (field.children ?? [])} />
                    )}
                </div>
            )}
        </div>
    );
}

function Children({ fields, inferred }: { fields: ColumnField[]; inferred: boolean }) {
    const t = useTranslations('SQLConsoleSidebar');
    if (!fields.length) return <div className="py-1">{t('Empty fields')}</div>;
    return fields.map((child, i) => <ColumnTree key={child.name + ':' + i} field={child} inferred={inferred} />);
}

function SampledFields({ field, scope, open }: { field: ColumnField; scope: FieldScope; open: boolean }) {
    const t = useTranslations('SQLConsoleSidebar');
    const query = useQuery({
        queryKey: ['column-fields', scope.organizationId, scope.connectionId, scope.identityId, scope.database, scope.table, field.name],
        staleTime: Infinity,
        enabled: open,
        retry: false,
        queryFn: ({ signal }) => {
            const { organizationId, ...input } = scope;
            return executeActionClient<ColumnSample>(
                'schema.describeColumnFields',
                { ...input, column: field.name },
                { organizationId, currentConnectionId: input.connectionId, signal },
            );
        },
    });
    if (!open) return null;
    if (query.isPending) return <div role="status">{t('Sampling')}</div>;
    if (query.isError) {
        const denied = 'status' in query.error && query.error.status === 403;
        return (
            <div role="alert">
                {denied ? (
                    t('No access')
                ) : (
                    <button type="button" onClick={() => void query.refetch()}>
                        {t('Retry fields')}
                    </button>
                )}
            </div>
        );
    }
    return (
        <>
            <div className="my-1">
                <Badge variant="secondary" title={t('Sample rows', { count: query.data.sampleCount, limit: sampleLimit })}>
                    {t('Sampled', { count: query.data.sampleCount })}
                </Badge>
                {query.data.truncated && <span className="ml-1">{t('Truncated')}</span>}
            </div>
            <Children fields={query.data.fields} inferred />
        </>
    );
}
