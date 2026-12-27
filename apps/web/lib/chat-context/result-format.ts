import { z } from 'zod';

export const resultRule = z.object({
    field: z.string().min(1),
    type: z.string().nullable(),
    operator: z.enum(['>', '>=', '=', '<=', '<']),
    threshold: z.number().finite(),
});
export type ResultRule = z.infer<typeof resultRule>;

export function isHighlighted(value: unknown, rule: ResultRule) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return false;
    const num = Number(value);
    if (!Number.isFinite(num)) return false;
    switch (rule.operator) {
        case '>':
            return num > rule.threshold;
        case '>=':
            return num >= rule.threshold;
        case '<':
            return num < rule.threshold;
        case '<=':
            return num <= rule.threshold;
        case '=':
            return num === rule.threshold;
    }
}

export function validRule(raw: unknown, columns: { name: string; type: string | null }[]) {
    const parsed = resultRule.safeParse(raw);
    if (!parsed.success) return null;
    const field = columns.filter(item => item.name === parsed.data.field);
    return field.length === 1 && field[0].type === parsed.data.type ? parsed.data : null;
}
