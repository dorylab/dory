import { objectKinds, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { createSerializer, parseAsJson, parseAsString } from 'nuqs';
import { z } from 'zod';

const identifier = z.string().min(1).max(1024);
const location = z.object({
    connectionId: identifier,
    database: z.string().max(1024),
    schema: identifier.nullable(),
    table: identifier.nullable(),
    objectType: z.enum(objectKinds).optional(),
    catalog: identifier.nullable().optional(),
});

export const objectParsers = { objectSource: parseAsString, object: parseAsJson(location.parse) };
const serialize = createSerializer({ tab: parseAsString, ...objectParsers });

export function dictionaryUrl(organizationSlug: string, modelId: string, target: KnowledgeTarget) {
    return serialize('/' + encodeURIComponent(organizationSlug) + '/knowledge/' + encodeURIComponent(modelId), {
        tab: 'dictionary',
        objectSource: target.connectionId,
        object: target,
    });
}
