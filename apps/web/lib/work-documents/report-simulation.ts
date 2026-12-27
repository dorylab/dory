import type { ReportSimulation, ScenarioInput, WorkEvidence } from '@dory/shared/types/work-document';
import { z } from 'zod';

import { completeRows } from './report-explore';
import { reportNumber } from './format';

const identifier = z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)
    .refine(id => !['sum', 'count', 'constructor', 'prototype'].includes(id));
const numeric = z.number().finite().min(-1e12).max(1e12);
const inputSchema = z
    .object({
        id: identifier,
        label: z.string().trim().min(1).max(80),
        unit: z.string().max(24).optional(),
        control: z.enum(['number', 'slider', 'select']),
        minimum: numeric,
        maximum: numeric,
        step: z.number().positive().max(1e12),
        baseline: numeric,
        defaultValue: numeric,
        options: z.array(numeric).min(1).max(30).optional(),
    })
    .strict();
const outputSchema = z
    .object({
        id: identifier,
        label: z.string().trim().min(1).max(80),
        unit: z.string().max(24).optional(),
        display: z.enum(['number', 'percent', 'bar']),
        formula: z.string().min(1).max(320).describe('Use arithmetic + - * /, parentheses, input or output IDs, count() and sum([column]). No code, URLs or data access.'),
    })
    .strict();

export function validScenarioInput(input: ScenarioInput, value: number) {
    if (!Number.isFinite(value) || value < input.minimum || value > input.maximum) return false;
    if (input.control === 'select') return input.options?.includes(value) === true;
    const n = (value - input.minimum) / input.step;
    return Number.isSafeInteger(Math.round(n)) && Math.abs(n - Math.round(n)) < 1e-7;
}

export type SimulationIssue = 'invalidFormula' | 'invalidInput' | 'cycle' | 'divideByZero' | 'missingColumn' | 'incomplete' | 'overflow';
class SimulationError extends Error {
    constructor(public issue: SimulationIssue) {
        super(issue);
    }
}
type Variables = { resolve: (name: string) => number; aggregate: (column: string | null) => number; checking: boolean };

// Deliberately a small arithmetic language. No property access, coercion, user functions or dynamic code.
function calculate(expression: string, variables: Variables) {
    const pattern = /\s*(sum\s*\(\s*\[[^\]\[\n]{1,128}\]\s*\)|count\s*\(\s*\)|[A-Za-z][A-Za-z0-9_]*|\d+(?:\.\d+)?|[()+*/-])/y;
    const tokens: string[] = [];
    expression = expression.trim();
    while (pattern.lastIndex < expression.length) {
        const match = pattern.exec(expression);
        if (!match || tokens.length >= 96) throw new SimulationError('invalidFormula');
        tokens.push(match[1]);
    }
    let cursor = 0;
    function term(depth: number): number {
        if (depth > 16) throw new SimulationError('invalidFormula');
        const token = tokens[cursor++];
        if (!token) throw new SimulationError('invalidFormula');
        if (token === '-') return -term(depth + 1);
        if (token === '(') {
            const result = add(depth + 1);
            if (tokens[cursor++] !== ')') throw new SimulationError('invalidFormula');
            return result;
        }
        if (/^sum\s*\(/.test(token)) return variables.aggregate(token.slice(token.indexOf('[') + 1, token.indexOf(']')));
        if (/^count\s*\(/.test(token)) return variables.aggregate(null);
        if (/^\d/.test(token)) return Number(token);
        if (/^[A-Za-z]/.test(token)) return variables.resolve(token);
        throw new SimulationError('invalidFormula');
    }
    function multiply(depth: number) {
        let result = term(depth);
        while (tokens[cursor] === '*' || tokens[cursor] === '/') {
            const operation = tokens[cursor++];
            const value = term(depth);
            if (operation === '/' && value === 0 && !variables.checking) throw new SimulationError('divideByZero');
            result = operation === '*' ? result * value : result / (variables.checking ? 1 : value);
        }
        return result;
    }
    function add(depth: number) {
        let result = multiply(depth);
        while (tokens[cursor] === '+' || tokens[cursor] === '-') {
            const operation = tokens[cursor++];
            const value = multiply(depth);
            result = operation === '+' ? result + value : result - value;
        }
        return result;
    }
    const answer = add(0);
    if (cursor !== tokens.length) throw new SimulationError('invalidFormula');
    if (!variables.checking && !Number.isFinite(answer)) throw new SimulationError('overflow');
    return answer;
}

function evaluate(config: ReportSimulation, source?: WorkEvidence, inputs?: ReadonlyMap<string, number>, columns?: string[], references?: Set<string>) {
    const found = new Map<string, number>();
    const pending = new Set<string>();
    const sums = new Map<string, number>();
    if (source && (!completeRows(source) || !source.rows.length)) throw new SimulationError('incomplete');
    for (const input of config.inputs) {
        const value = inputs?.get(input.id) ?? input.baseline;
        if (!validScenarioInput(input, value)) throw new SimulationError('invalidInput');
        found.set(input.id, value);
    }
    function resolve(name: string): number {
        if (found.has(name)) return found.get(name)!;
        if (pending.has(name)) throw new SimulationError('cycle');
        const output = config.outputs.find(candidate => candidate.id === name);
        if (!output) throw new SimulationError('invalidFormula');
        pending.add(name);
        const answer = calculate(output.formula, {
            resolve,
            checking: !source,
            aggregate(column) {
                if (column === null) return source?.rows.length ?? 1;
                references?.add(column);
                if (columns && !columns.includes(column)) throw new SimulationError('missingColumn');
                if (!source) return 1;
                if (sums.has(column)) return sums.get(column)!;
                if (!source.columns.includes(column)) throw new SimulationError('missingColumn');
                let total = 0;
                for (const row of source.rows) {
                    const value = Object.hasOwn(row, column) ? reportNumber(row[column]) : null;
                    if (value === null) throw new SimulationError('missingColumn');
                    total += value;
                }
                sums.set(column, total);
                return total;
            },
        });
        pending.delete(name);
        found.set(name, answer);
        return answer;
    }
    return config.outputs.map(output => resolve(output.id));
}

export const reportSimulationSchema = z
    .object({ inputs: z.array(inputSchema).min(1).max(8), outputs: z.array(outputSchema).min(1).max(8) })
    .strict()
    .superRefine((config, ctx) => {
        const ids = [...config.inputs, ...config.outputs].map(item => item.id);
        if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Input and output names must be unique.' });
        for (const input of config.inputs) {
            if (
                input.minimum >= input.maximum ||
                !validScenarioInput(input, input.baseline) ||
                !validScenarioInput(input, input.defaultValue) ||
                (input.control === 'select' &&
                    (!input.options || new Set(input.options).size !== input.options.length || input.options.some(value => value < input.minimum || value > input.maximum)))
            )
                ctx.addIssue({ code: 'custom', message: 'Invalid scenario control, range or default.' });
        }
        try {
            evaluate(config);
        } catch (error) {
            ctx.addIssue({ code: 'custom', message: error instanceof SimulationError ? error.issue : 'invalidFormula' });
        }
    });

export function simulationColumns(config: ReportSimulation) {
    const references = new Set<string>();
    evaluate(config, undefined, undefined, undefined, references);
    return [...references];
}

export function validateSimulationColumns(config: ReportSimulation, columns: string[]) {
    evaluate(config, undefined, undefined, columns);
}

export function runSimulation(config: ReportSimulation, source: WorkEvidence, values: ReadonlyMap<string, number>) {
    try {
        const parsed = reportSimulationSchema.safeParse(config);
        if (!parsed.success) return { issue: 'invalidFormula' as SimulationIssue };
        const actual = evaluate(parsed.data, source);
        const simulated = evaluate(parsed.data, source, values);
        return { outputs: config.outputs.map((output, i) => ({ ...output, actual: actual[i], simulated: simulated[i] })) };
    } catch (error) {
        return { issue: error instanceof SimulationError ? error.issue : ('invalidFormula' as SimulationIssue) };
    }
}

export function marginPreset(revenue: string, cost: string): ReportSimulation {
    const input = { id: 'change', label: 'Δ %', control: 'slider', minimum: -50, maximum: 50, step: 1, baseline: 0, defaultValue: 0, unit: '%' } as const;
    return {
        inputs: [input],
        outputs: [
            { id: 'revenue', label: revenue, formula: 'sum([' + revenue + ']) * (1 + change / 100)', display: 'bar' },
            { id: 'profit', label: revenue + ' − ' + cost, formula: 'revenue - sum([' + cost + '])', display: 'number' },
            { id: 'margin', label: '%', formula: 'profit / revenue', display: 'percent' },
        ],
    };
}
