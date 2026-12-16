import { z } from 'zod';

import type { BackendManifest } from './backend.ts';

type Scalar = string | number | boolean | null;
type JsonType = 'object' | 'array' | 'null' | 'boolean' | 'string' | 'integer' | 'number';
export type BackendSchema = {
    type?: JsonType | JsonType[];
    enum?: Scalar[];
    const?: Scalar;
    anyOf?: BackendSchema[];
    oneOf?: BackendSchema[];
    format?: 'uuid';
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    minLength?: number;
    maxLength?: number;
    minItems?: number;
    maxItems?: number;
    items?: BackendSchema;
    properties?: Record<string, BackendSchema>;
    propertyNames?: BackendSchema;
    required?: string[];
    additionalProperties?: false | BackendSchema;
};
export type BackendContract = { contractVersion: 1; methods: Record<string, { input: BackendSchema; output: BackendSchema; progress: BackendSchema; chunk?: BackendSchema }> };
export type PortableContract = BackendContract;

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const size = z.int().nonnegative();
const jsonType = z.enum(['object', 'array', 'null', 'boolean', 'string', 'integer', 'number']);
const uuid = z.uuid();
const prop = z
    .string()
    .max(512)
    .refine(name => name !== '__proto__');
const jsonSchema: z.ZodType<BackendSchema> = z.lazy(() =>
    z.strictObject({
        type: z.union([jsonType, z.array(jsonType).min(1).max(7)]).optional(),
        enum: z.array(scalar).min(1).max(256).optional(),
        const: scalar.optional(),
        anyOf: z.array(jsonSchema).min(1).max(32).optional(),
        oneOf: z.array(jsonSchema).min(1).max(32).optional(),
        format: z.literal('uuid').optional(),
        minimum: z.number().optional(),
        maximum: z.number().optional(),
        exclusiveMinimum: z.number().optional(),
        exclusiveMaximum: z.number().optional(),
        minLength: size.optional(),
        maxLength: size.optional(),
        minItems: size.optional(),
        maxItems: size.optional(),
        items: jsonSchema.optional(),
        properties: z.record(prop, jsonSchema).optional(),
        propertyNames: jsonSchema.optional(),
        required: z.array(prop).optional(),
        additionalProperties: z.union([z.literal(false), jsonSchema]).optional(),
    }),
);
const procedure = z.strictObject({
    input: jsonSchema,
    output: jsonSchema,
    chunk: jsonSchema.optional(),
    progress: jsonSchema.default({ type: 'number', minimum: 0, maximum: 1 }),
});
const contract = z.strictObject({ contractVersion: z.literal(1), methods: z.record(prop, procedure) });

// Restrict recursion before parsing any untrusted JSON contract. In particular,
// no remote references, regex evaluation, code generation or custom validators.
function plain(value: unknown, depth = 0): boolean {
    if (depth > 64) return false;
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
    if (typeof value === 'number') return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
    if (typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.every(entry => plain(entry, depth + 1));
    const proto = Object.getPrototypeOf(value);
    return (proto === Object.prototype || proto === null) && Object.values(value).every(entry => plain(entry, depth + 1));
}

export function parseBackendContract(backend: BackendManifest, raw: unknown): BackendContract {
    if (!plain(raw) || new TextEncoder().encode(JSON.stringify(raw)).length > 1024 * 1024) throw Error('INVALID_BACKEND_CONTRACT');
    const result = contract.safeParse(raw);
    if (
        !result.success ||
        Object.keys(result.data.methods).length !== Object.keys(backend.methods).length ||
        !Object.keys(backend.methods).every(name => Object.hasOwn(result.data.methods, name))
    )
        throw Error('INVALID_BACKEND_CONTRACT');
    return result.data;
}

// This interpreter accepts only the data-only schema subset above. It never
// constructs a validator or executes code supplied in a release.
export function validateBackendValue(schema: BackendSchema, value: unknown): boolean {
    let budget = 1_000_000;
    function matches(rule: BackendSchema, item: unknown): boolean {
        if (--budget < 0) return false;
        if (Object.hasOwn(rule, 'const') && item !== rule.const) return false;
        if (rule.enum && !rule.enum.some(candidate => candidate === item)) return false;
        if (rule.anyOf && !rule.anyOf.some(candidate => matches(candidate, item))) return false;
        if (rule.oneOf && rule.oneOf.filter(candidate => matches(candidate, item)).length !== 1) return false;
        const types = Array.isArray(rule.type) ? rule.type : rule.type ? [rule.type] : undefined;
        const actual = item === null ? 'null' : Array.isArray(item) ? 'array' : typeof item;
        if (types && !types.some(t => t === actual || (t === 'integer' && Number.isSafeInteger(item)))) return false;
        if (typeof item === 'number')
            return (
                (rule.minimum === undefined || item >= rule.minimum) &&
                (rule.maximum === undefined || item <= rule.maximum) &&
                (rule.exclusiveMinimum === undefined || item > rule.exclusiveMinimum) &&
                (rule.exclusiveMaximum === undefined || item < rule.exclusiveMaximum)
            );
        if (typeof item === 'string') return item.length >= (rule.minLength ?? 0) && item.length <= (rule.maxLength ?? Infinity) && (!rule.format || uuid.safeParse(item).success);
        if (Array.isArray(item)) {
            const nested = rule.items;
            return item.length >= (rule.minItems ?? 0) && item.length <= (rule.maxItems ?? Infinity) && (!nested || item.every(entry => matches(nested, entry)));
        }
        if (item && typeof item === 'object') {
            if (rule.required?.some(name => !Object.hasOwn(item, name))) return false;
            for (const [name, entry] of Object.entries(item)) {
                if (rule.propertyNames && !matches(rule.propertyNames, name)) return false;
                const nested = rule.properties && Object.hasOwn(rule.properties, name) ? rule.properties[name] : rule.additionalProperties;
                if (nested === false || (nested && !matches(nested, entry))) return false;
            }
        }
        return true;
    }
    return plain(value) && matches(schema, value) && budget >= 0;
}
