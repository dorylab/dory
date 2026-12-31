import type { PostgresDBClient } from '@dory/shared';
import { knowledgeSearchTokens, matchKnowledge } from '@dory/shared/utils/knowledge-search';
import { knowledgeSourceDisplayName } from '@dory/shared/utils/knowledge-source-name';
import { and, eq, exists, inArray, isNotNull, isNull, ne, notExists, notInArray, or, sql, type SQLWrapper } from 'drizzle-orm';

import {
    connections,
    knowledgeAppSources,
    knowledgeConnectorItems as items,
    knowledgeConnectors as connectors,
    knowledgeModels as models,
    knowledgeModelSources as links,
    knowledgeSources as sources,
    knowledgeVerifiedQueries as queries,
} from '../../schemas';

function matches(terms: string[], ...fields: SQLWrapper[]) {
    if (!terms.length) return undefined;
    const patterns = terms.map(term => '%' + term.replace(/[\\%_]/g, '\\$&') + '%');
    return sql`concat_ws(' ', ${sql.join(fields, sql`, `)}) ilike any(${sql.param(patterns)}::text[])`;
}

// Pick the longest matching phrase, including CJK n-grams, before clipping the body.
function excerpt(body: SQLWrapper, terms: string[]) {
    if (!terms.length) return sql<string>`left(${body}, 800)`;
    return sql<string>`substring(${body} from greatest(1, coalesce((
        select strpos(lower(${body}), term) from unnest(${sql.param(terms)}::text[]) term
        where strpos(lower(${body}), term) > 0 order by length(term) desc, term limit 1
    ), 1) - 180) for 800)`;
}

function digest(value: SQLWrapper) {
    return sql<string>`encode(sha256(convert_to(${value}, 'UTF8')), 'hex')`;
}

// Deleted connections leave a scope tombstone. Do not expose such documents
// through direct references, generation context, or search until relinked.
export function availableDocument(db: Pick<PostgresDBClient, 'select'>) {
    // Object Markdown can only be read after resolving its full target.
    return and(
        isNull(sources.objectTarget),
        or(
            isNull(sources.connectionId),
            exists(
                db
                    .select({ id: links.connectionId })
                    .from(links)
                    .leftJoin(connections, eq(connections.id, links.nativeConnectionId))
                    .leftJoin(knowledgeAppSources, eq(knowledgeAppSources.id, links.appConnectionId))
                    .where(
                        and(
                            eq(links.knowledgeModelId, sources.knowledgeModelId),
                            eq(links.connectionId, sources.connectionId),
                            or(
                                and(eq(connections.organizationId, sources.organizationId), isNull(connections.deletedAt)),
                                eq(knowledgeAppSources.organizationId, sources.organizationId),
                            ),
                        ),
                    ),
            ),
        ),
    );
}

export async function searchDocuments(db: Pick<PostgresDBClient, 'select'>, organizationId: string, modelIds: string[], connectionIds: string[] | null, terms: string[]) {
    const path = sql`case when ${connectors.provider} <> 'linear' then ${items.remotePath} end`;
    const rows = await db
        .select({
            id: sources.id,
            knowledgeModelId: sources.knowledgeModelId,
            connectionId: sources.connectionId,
            currentRevision: sources.currentRevision,
            fileName: sources.fileName,
            format: sources.format,
            updatedAt: sources.updatedAt,
            connectorId: items.connectorId,
            connectorProvider: connectors.provider,
            remotePath: items.remotePath,
            remoteTitle: items.remoteTitle,
            sourceUrl: items.sourceUrl,
            excerpt: excerpt(sources.contentText, terms),
            // Match the existing read/audit hash over JSON.stringify({ id, contentText }).
            revision: digest(sql`'{"id":' || to_json(${sources.id})::text || ',"contentText":' || to_json(${sources.contentText})::text || '}'`),
        })
        .from(sources)
        .leftJoin(items, eq(items.knowledgeSourceId, sources.id))
        .leftJoin(connectors, eq(connectors.id, items.connectorId))
        .where(
            and(
                eq(sources.organizationId, organizationId),
                inArray(sources.knowledgeModelId, modelIds),
                availableDocument(db),
                connectionIds ? or(isNull(sources.connectionId), inArray(sources.connectionId, connectionIds)) : undefined,
                matches(terms, sources.fileName, items.remoteTitle, path, sources.format, connectors.provider, sources.contentText),
            ),
        );
    return rows
        .map(row => {
            const fileName = knowledgeSourceDisplayName(row);
            const score = matchKnowledge(
                terms,
                fileName,
                [row.connectorProvider === 'linear' ? null : row.remotePath, row.format, row.connectorProvider, row.excerpt].filter(Boolean).join(' '),
            ).score;
            return { ...row, fileName, score };
        })
        .filter(row => row.score > 0);
}

export type KnowledgeCatalogInput = {
    organizationId: string;
    knowledgeModelId?: string | null;
    knowledgeModelIds?: string[];
    authorizedSourceIds?: string[] | null;
    connectionIds: string[] | null;
    query: string;
    documents: boolean;
    queries: boolean;
};

/** A filter for one connection may narrow results. Authorization must cover every link of the base. */
export function authorizedKnowledgeModel(db: Pick<PostgresDBClient, 'select'>, authorized?: string[] | null, selected?: string[] | null) {
    if (authorized?.length === 0 || selected?.length === 0) return sql`false`;
    const linked = eq(links.knowledgeModelId, models.id);
    return and(
        exists(
            db
                .select({ id: links.connectionId })
                .from(links)
                .where(and(linked, selected ? inArray(links.connectionId, selected) : undefined)),
        ),
        notExists(
            db
                .select({ id: links.connectionId })
                .from(links)
                .leftJoin(connections, eq(links.nativeConnectionId, connections.id))
                .leftJoin(knowledgeAppSources, eq(links.appConnectionId, knowledgeAppSources.id))
                .where(
                    and(
                        linked,
                        or(
                            isNotNull(connections.deletedAt),
                            ne(connections.organizationId, models.organizationId),
                            ne(knowledgeAppSources.organizationId, models.organizationId),
                            authorized ? notInArray(links.connectionId, authorized) : undefined,
                        ),
                    ),
                ),
        ),
    );
}

export async function searchKnowledgeCatalog(db: Pick<PostgresDBClient, 'select'>, input: KnowledgeCatalogInput) {
    const terms = knowledgeSearchTokens(input.query);
    const allowed = input.connectionIds;
    const bases = await db
        .select({
            id: models.id,
            name: models.name,
            description: models.description,
            updatedAt: models.updatedAt,
            rulesId: sources.id,
            guideExcerpt: input.documents ? excerpt(models.businessContextMd, terms) : sql<string>`''`,
            guideRevision: input.documents ? digest(sql`to_json(${models.businessContextMd})::text`) : sql<string>`''`,
        })
        .from(models)
        .leftJoin(sources, and(eq(sources.knowledgeModelId, models.id), eq(sources.systemRole, 'analysis_rules')))
        .where(
            and(
                eq(models.organizationId, input.organizationId),
                input.knowledgeModelId ? eq(models.id, input.knowledgeModelId) : undefined,
                input.knowledgeModelIds ? inArray(models.id, input.knowledgeModelIds) : undefined,
                authorizedKnowledgeModel(db, input.authorizedSourceIds, allowed),
            ),
        );
    const ids = bases.map(base => base.id);
    const [connections, documents, verified] = ids.length
        ? await Promise.all([
              db
                  .select({ modelId: links.knowledgeModelId, id: links.connectionId })
                  .from(links)
                  .where(and(inArray(links.knowledgeModelId, ids), allowed ? inArray(links.connectionId, allowed) : undefined)),
              input.documents ? searchDocuments(db, input.organizationId, ids, allowed, terms) : [],
              input.queries
                  ? db
                        .select({
                            id: queries.id,
                            knowledgeModelId: queries.knowledgeModelId,
                            sourceConnectionId: queries.sourceConnectionId,
                            savedQueryId: queries.savedQueryId,
                            revision: queries.revision,
                            question: queries.question,
                            title: queries.title,
                            description: queries.description,
                            updatedAt: queries.updatedAt,
                        })
                        .from(queries)
                        .where(
                            and(
                                inArray(queries.knowledgeModelId, ids),
                                allowed ? inArray(queries.sourceConnectionId, allowed) : undefined,
                                matches(terms, queries.title, queries.question, queries.description, queries.sql),
                            ),
                        )
                  : [],
          ])
        : [[], [], []];
    return { bases: bases.map(base => ({ ...base, connectionIds: connections.filter(link => link.modelId === base.id).map(link => link.id) })), documents, verified };
}
