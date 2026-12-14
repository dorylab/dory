// UTC-aligned intervals keep time labels readable in both preview and stored-result charts.
export const MAX_TIME_BUCKETS = 30;
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const widths = [1, 10, 100, 1000, 5000, 15000, minute, 5 * minute, 15 * minute, hour, 3 * hour, 6 * hour, 12 * hour, day, 7 * day, 30 * day, 90 * day, 365 * day];

export function chartTimeBucketWidth(first: number, last: number) {
    return (
        widths.find(width => Math.floor(last / width) - Math.floor(first / width) < MAX_TIME_BUCKETS) ??
        Math.max(day, Math.ceil((last - first + 1) / ((MAX_TIME_BUCKETS - 1) * day)) * day)
    );
}
