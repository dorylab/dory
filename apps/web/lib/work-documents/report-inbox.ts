import type { ScheduleView } from '@dory/shared/types/report-automation';

export type InboxEntry = {
    jobId: string;
    runId: string;
    name: string;
    updatedAt: string;
    time: string;
    scheduled: boolean;
    readAt: string | null;
};

export function getInboxEntries(jobs: ScheduleView[]): InboxEntry[] {
    const entries: InboxEntry[] = [];
    for (const job of jobs) {
        if (job.channel !== 'inbox' || job.reason === 'access' || job.state === 'cancelled') continue;
        for (const run of job.runs) {
            if (run.state !== 'accepted') continue;
            entries.push({
                jobId: job.id,
                runId: run.id,
                name: job.name,
                updatedAt: job.updatedAt,
                time: run.finishedAt ?? run.scheduledAt,
                scheduled: run.finishedAt == null,
                readAt: run.readAt,
            });
        }
    }
    return entries.sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || a.jobId.localeCompare(b.jobId) || a.runId.localeCompare(b.runId));
}

export function countUnread(entries: InboxEntry[]) {
    return entries.filter(entry => !entry.readAt).length;
}
