import { createSerializer, parseAsBoolean, parseAsString, parseAsStringLiteral } from 'nuqs/server';

export const reportListParsers = {
    q: parseAsString.withDefault(''),
    connectionId: parseAsString.withDefault(''),
    archiveState: parseAsStringLiteral(['active', 'archived', 'all'] as const),
    archived: parseAsBoolean.withDefault(false),
};

export const serializeReportList = createSerializer(reportListParsers);

export const automationParsers = {
    tab: parseAsStringLiteral(['automation'] as const),
    view: parseAsStringLiteral(['schedules', 'inbox'] as const).withDefault('schedules'),
    attention: parseAsBoolean.withDefault(false),
    unread: parseAsBoolean.withDefault(false),
};

export const serializeAutomation = createSerializer(automationParsers);
