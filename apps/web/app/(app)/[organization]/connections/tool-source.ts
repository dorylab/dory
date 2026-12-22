import { createSerializer, parseAsString } from 'nuqs';

export const toolSourceParams = { sourceConnectionId: parseAsString };
export const serializeToolSource = createSerializer(toolSourceParams);
