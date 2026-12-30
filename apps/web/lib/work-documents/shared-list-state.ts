import { createSerializer, parseAsStringLiteral } from 'nuqs/server';

export const sharedListParsers = {
    kind: parseAsStringLiteral(['all', 'report', 'work'] as const).withDefault('all'),
};

export const serializeSharedList = createSerializer(sharedListParsers);
