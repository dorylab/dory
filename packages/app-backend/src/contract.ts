import { z } from 'zod';
import type { BackendSchema, BackendContract } from '@getdory/app-protocol';

export interface Procedure {
    input: z.ZodType;
    output: z.ZodType;
    /** Declare chunk for an async generator. The return value is validated against output. */
    chunk?: z.ZodType;
    /** Defaults to a number from zero through one. */
    progress?: z.ZodType;
}
export type Contract = Record<string, Procedure>;

export function procedure<const P extends Procedure>(declaration: P): P {
    return declaration;
}

export function defineContract<const C extends Contract>(declaration: C): C {
    return declaration;
}

// Produce portable JSON during the isolated build. Refuse transformations and
// custom checks even when Zod can serialize their underlying primitive type.
function convert(schema: z.ZodType): BackendSchema {
    if (schema._zod.def.type === 'optional') throw Error('INVALID_BACKEND_CONTRACT');
    const json = z.toJSONSchema(schema, {
        override: ({ zodSchema, jsonSchema }) => {
            const def = zodSchema._zod.def;
            if (
                ('coerce' in def && def.coerce) ||
                !['object', 'record', 'array', 'string', 'number', 'int', 'boolean', 'null', 'enum', 'literal', 'optional', 'nullable', 'union', 'unknown', 'never'].includes(
                    def.type,
                ) ||
                def.checks?.some(
                    check => !['less_than', 'greater_than', 'number_format', 'min_length', 'max_length', 'length_equals', 'string_format'].includes(check._zod.def.check),
                )
            )
                throw Error('INVALID_BACKEND_CONTRACT');
            // The host validates UUIDs itself and deliberately rejects executable regexes.
            if (jsonSchema.format === 'uuid') delete jsonSchema.pattern;
        },
    });
    delete json.$schema;
    return json as BackendSchema;
}

export function generateContract(contract: Contract): BackendContract {
    return {
        contractVersion: 1,
        methods: Object.fromEntries(
            Object.entries(contract).map(([method, shape]) => [
                method,
                {
                    input: convert(shape.input),
                    output: convert(shape.output),
                    ...(shape.chunk ? { chunk: convert(shape.chunk) } : {}),
                    progress: convert(shape.progress ?? z.number().min(0).max(1)),
                },
            ]),
        ),
    };
}
