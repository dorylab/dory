import { createSerializer, parseAsString } from 'nuqs';

export const dataCompareEntryParsers = {
    sourceConnection: parseAsString,
    sourceDatabase: parseAsString,
    sourceTable: parseAsString,
    targetConnection: parseAsString,
    targetDatabase: parseAsString,
    targetTable: parseAsString,
};

export const serializeDataCompareEntry = createSerializer(dataCompareEntryParsers);
