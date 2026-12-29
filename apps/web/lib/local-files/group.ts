import { z } from 'zod';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { LocalFileRelationManifest } from '@dory/shared/types/local-files';
import { normalizeIdentifier, uniqueName } from '@dory/shared/utils/file-tables';

const name = z.string().trim().min(1).max(128);
export const desktopGroup = z
    .object({
        name,
        files: z
            .array(z.object({ filePath: z.string().min(1), tableName: name }).strict())
            .min(2)
            .max(256),
    })
    .strict();
export const uploadGroup = z
    .object({
        name,
        files: z
            .array(z.object({ uploadId: z.string().uuid(), tableName: name }).strict())
            .min(2)
            .max(256),
    })
    .strict();

export function groupRelations<T extends LocalFileRelationManifest>(groups: { tableName: string; relations: T[] }[]) {
    const used = new Set<string>();
    return groups.flatMap(({ tableName, relations }) => {
        if (!relations.length || used.size + relations.length > 256) throw new DatabaseError('Select files with a total of 2 to 256 tables.', 400);
        const base = normalizeIdentifier(tableName, 'data');
        return relations.map(relation => ({
            ...relation,
            relationName: uniqueName(relations.length === 1 ? base : base + '_' + relation.relationName, used),
        }));
    });
}
