import type { ReportCadence } from '../types/report-automation';

const minute = 60000;
// Resolve local calendar slots through the zone's actual offsets. A nonexistent
// wall-clock time is skipped, and an ambiguous time uses its first occurrence.
export function reportSlot(cadence: ReportCadence, at: Date, direction: 'next' | 'latest') {
    const { frequency, zone, hour, minute: m, weekday } = cadence;
    if (
        !Number.isInteger(m) ||
        m < 0 ||
        m > 59 ||
        !Number.isInteger(hour) ||
        hour < 0 ||
        hour > 23 ||
        !Number.isInteger(weekday) ||
        weekday < 0 ||
        weekday > 6 ||
        !Number.isFinite(+at)
    )
        throw new RangeError('Invalid report schedule');
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const local = (ms: number) => {
        const parts = Object.fromEntries(fmt.formatToParts(ms).map(p => [p.type, Number(p.value)]));
        return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    };
    const now = local(+at);
    const base = new Date(now);
    base.setUTCMinutes(m, 0, 0);
    if (frequency !== 'hourly') base.setUTCHours(hour);
    if (frequency === 'weekly') base.setUTCDate(base.getUTCDate() + (weekday - base.getUTCDay()));
    const step = minute * 60 * (frequency === 'weekly' ? 168 : frequency === 'daily' ? 24 : 1);
    const sign = direction === 'next' ? 1 : -1;
    const offsets = new Set<number>();
    for (let i = -1; i <= 4; i++) {
        const slot = +base + step * i * sign;
        for (const dt of [-86400000, 0, 86400000]) offsets.add(local(slot + dt) - (slot + dt));
        const candidates = [...offsets].map(offset => slot - offset).filter(instant => local(instant) === slot);
        if (!candidates.length) continue;
        const instant = Math.min(...candidates);
        if (direction === 'next' ? instant > +at : instant <= +at) return new Date(instant);
    }
    throw new RangeError('Invalid report schedule');
}
