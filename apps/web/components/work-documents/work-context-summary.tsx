'use client';

import type { UIMessage } from 'ai';
import { useTranslations } from 'next-intl';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getSqlResultFromPart } from '@/lib/agent-runs/sql-result';
import { chatReferenceSchema } from '@/lib/chat-context/types';

export function WorkContextSummary({ messages, scope, sourceNames }: { messages: UIMessage[]; scope: AnalysisScope; sourceNames: Record<string, string> }) {
    const t = useTranslations('WorkConversationActions');
    const work = useTranslations('WorkDocuments');
    const labels = new Set<string>();
    if (scope.connectionMode === 'none') labels.add(work('Projects.NoSources'));
    else if (scope.connectionMode === 'auto' || !scope.connectionIds.length) labels.add([work('ScopePicker.Sources'), work('ScopePicker.Auto')].join(' · '));
    for (const id of scope.connectionIds) {
        const db = scope.databasesByConnection?.[id];
        labels.add([sourceNames[id] ?? id, ...(Array.isArray(db) ? db : db ? [db] : [])].join(' / '));
    }
    let partial = false;
    for (const message of messages) {
        const meta = message.metadata as { references?: unknown } | undefined;
        for (const item of Array.isArray(meta?.references) ? meta.references : []) {
            const parsed = chatReferenceSchema.safeParse(item);
            if (!parsed.success) continue;
            const ref = parsed.data;
            if (ref.kind === 'report') {
                const version = ref.version ?? ref.revision;
                labels.add([ref.title, version && 'v' + version, ref.visualTitle ?? ref.visualId].filter(Boolean).join(' · '));
            } else if (ref.kind === 'table') {
                labels.add([sourceNames[ref.connectionId] ?? ref.connectionId, ref.database, ref.schema, ref.table].filter(Boolean).join(' / '));
            } else labels.add(ref.title);
        }
        for (const part of message.parts) {
            if (part.type === 'file' && part.filename) labels.add(part.filename);
            if (!partial && getSqlResultFromPart(part)?.truncated) partial = true;
        }
    }
    if (!labels.size && !partial) return null;
    return (
        <section className="space-y-1.5 text-xs" data-testid="work-context-summary">
            <h3 className="text-sm font-medium">{t('Context')}</h3>
            <ul className="max-h-36 overflow-auto space-y-1 text-muted-foreground">
                {[...labels].map(label => (
                    <li key={label} className="break-words">
                        {label}
                    </li>
                ))}
            </ul>
            {partial && <p className="text-muted-foreground">{t('Partial')}</p>}
        </section>
    );
}
