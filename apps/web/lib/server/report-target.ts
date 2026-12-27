import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { z } from 'zod';

import type { workPatchSchema } from '@/lib/work-documents/schema';

// A component-only turn may upsert its binding, but cannot rewrite the document around it.
export function assertVisualPatch(id: string, patch: z.infer<typeof workPatchSchema> | undefined) {
    if (
        !patch ||
        patch.edits.length ||
        patch.title !== undefined ||
        patch.appendText ||
        patch.evidenceGroups ||
        patch.embedVisualIds?.length ||
        patch.visuals?.length !== 1 ||
        patch.visuals[0].id !== id
    )
        throw new DatabaseError('Update only the selected component. Pass edits: [] and exactly its visual configuration.', 403);
}
