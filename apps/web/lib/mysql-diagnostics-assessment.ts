import type { DiagnosticSection, MySqlInstanceSnapshot } from '@dory/drivers/types';

export const LONG_QUERY_SECONDS = 30;
export const LONG_TRANSACTION_SECONDS = 60;

export const DIAGNOSTIC_SECTIONS = ['sessions', 'transactions', 'rowLocks', 'metadataLocks'] as const;
export type DiagnosticTab = (typeof DIAGNOSTIC_SECTIONS)[number];

function visibleRows<T>(section: DiagnosticSection<T>): readonly T[] {
    return section.status === 'available' ? section.rows : [];
}

export function assessMySqlDiagnostics(snapshot: MySqlInstanceSnapshot) {
    const limited = DIAGNOSTIC_SECTIONS.filter(key => {
        const section = snapshot[key];
        return section.status !== 'available' || section.truncated;
    });
    const sessions = visibleRows(snapshot.sessions);
    const idleSessionIds = new Set(sessions.filter(row => row.command === 'Sleep').map(row => row.id));
    const longQueries = sessions.filter(row => (row.command === 'Query' || row.command === 'Execute') && row.seconds >= LONG_QUERY_SECONDS);
    const longTransactions = visibleRows(snapshot.transactions).filter(row => row.seconds >= LONG_TRANSACTION_SECONDS);
    const idleLongTransactions = longTransactions.filter(row => row.sessionId !== null && idleSessionIds.has(row.sessionId));

    const findings = [
        { tab: 'rowLocks', kind: 'RowLockFinding', count: visibleRows(snapshot.rowLocks).length },
        { tab: 'metadataLocks', kind: 'MetadataLockFinding', count: visibleRows(snapshot.metadataLocks).length },
        { tab: 'transactions', kind: 'LongTransactionFinding', count: longTransactions.length },
        { tab: 'sessions', kind: 'LongQueryFinding', count: longQueries.length },
    ] as const;
    const observed = findings.filter(finding => finding.count > 0);
    return {
        verdict: observed.length ? 'Attention' : limited.length ? 'Limited' : 'Clear',
        observed,
        limited,
        idleLongTransactions: idleLongTransactions.length,
    } as const;
}
