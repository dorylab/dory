// Work queries, review and the dashboard must agree about both endpoints.
// These are inclusive calendar dates. They do not imply that every day has data.
function calendarDate(value: unknown) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T| )/.test(value)) return;
    const iso = value.slice(0, 10);
    const time = Date.parse(iso);
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso) return iso;
}

export function calendarCoverage(from: unknown, through: unknown) {
    const start = calendarDate(from);
    const end = calendarDate(through);
    if (!start || !end || start > end) return;
    const dayMs = 86_400_000;
    const calendarDaysInclusive = (Date.parse(end) - Date.parse(start)) / dayMs + 1;
    const partialBoundaryMonths = new Set<string>();
    if (!start.endsWith('-01')) partialBoundaryMonths.add(start.slice(0, 7));
    if (new Date(Date.parse(end) + dayMs).getUTCDate() !== 1) partialBoundaryMonths.add(end.slice(0, 7));
    const partialMonthRanges = [...partialBoundaryMonths].map(month => {
        const first = month + '-01';
        const next = new Date(first);
        next.setUTCMonth(next.getUTCMonth() + 1);
        const last = new Date(next.getTime() - dayMs).toISOString().slice(0, 10);
        return { from: start > first ? start : first, through: end < last ? end : last };
    });
    return { start, end, calendarDaysInclusive, partialBoundaryMonths: [...partialBoundaryMonths], partialMonthRanges };
}

export function aggregateCoverage(row: Record<string, unknown>, columns = Object.keys(row)) {
    for (const [start, end] of [
        ['first', 'last'],
        ['min', 'max'],
        ['start', 'end'],
    ]) {
        for (const suffix of ['_day', '_date']) {
            const a = start + suffix;
            const b = end + suffix;
            if (!columns.includes(a) || !columns.includes(b)) continue;
            const range = calendarCoverage(row[a], row[b]);
            if (range) return range;
        }
    }
}
