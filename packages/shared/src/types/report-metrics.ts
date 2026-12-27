/** Aggregate only. Do not extend this response with identifiers or examples. */
export type ReportMetrics = {
    since: string;
    until: string;
    reports: { created: number; reopened: number };
    saves: { attempts: number; failed: number; conflicts: number };
    filters: { attempts: number; failed: number; mismatches: number };
    queue: { items: number; repeated: number } | null;
    refresh: { runs: number; meanSeconds: number | null; maxSeconds: number | null };
    delivery: { attempts: number; failed: number; unknown: number };
};
