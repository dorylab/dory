import { randomBytes, randomInt } from 'node:crypto';
import { createDataSchema, fingerprint, rowDataStream, type DataSource } from '@dory/data-plane';
import type { BaseConnection } from '@dory/drivers/core';
import { compileWorkWrites, workImportInput } from '@dory/drivers/work-writes';
import { PartialWriteError, datasetSchemaHash, TRANSFORM_VERSION, validateTargetCoverage, type ImportColumnMappingV1, type ImportTarget, type TargetColumn } from '@dory/import';
import type { WorkWriteStep } from '@dory/shared/types/work-write';
import { auditWorkImport } from './sql-audit';

// Only an unqualified, affirmative request for synthetic rows can select this tool.
// Never infer a write from an example, SQL request, quoted text or attachment.
export function randomImportRequest(text: string) {
    const input = text.trim().replace(/[。.!！]$/, '');
    const zh =
        /^(?:请|麻烦)?(?:帮我)?(?:往|向|在)\s*[`"]?([a-zA-Z_]\w*)[`"]?\s*(?:表)?(?:里面|里|中)?\s*随机(?:导入|插入|添加|生成|写入)\s*(\d+)\s*(?:条|行)(?:测试|模拟|随机)?(?:数据|记录)?$/u.exec(
            input,
        );
    const en = /^(?:please )?(?:insert|import|append) (\d+) random (?:test |mock )?(?:rows|records) (?:into|to) (?:the )?[`"]?([a-z_]\w*)[`"]?(?: table)?$/i.exec(input);
    return zh ? { table: zh[1], count: Number(zh[2]) } : en ? { table: en[2], count: Number(en[1]) } : null;
}

export function requestedInsertCount(text: string) {
    const match = /(?:导入|插入|添加|写入)\s*(\d+)\s*(?:条|行)|\b(?:insert|import|append)\s+(\d+)\s+(?:random\s+)?(?:rows|records)\b/i.exec(text);
    return match ? Number(match[1] ?? match[2]) : undefined;
}

function sample(c: TargetColumn, token: string, index: number) {
    switch (c.importType) {
        case 'string':
            return /e_?mail/i.test(c.name) ? token + '@example.com' : token;
        case 'boolean':
            return Boolean(randomInt(2));
        case 'int64':
            return index + 1;
        case 'float64':
            return randomInt(10000) / 100;
        case 'date':
            return new Date(Date.now() - randomInt(365) * 86400000).toISOString().slice(0, 10);
        case 'datetime':
            return new Date(Date.now() - randomInt(31536000) * 1000).toISOString();
    }
}

function mapping(columns: TargetColumn[]): ImportColumnMappingV1[] {
    return columns.map((c, order) => ({ source: c.name, target: c.name, targetType: c.importType, ignored: false, order }));
}

export async function planRandomImport(driver: BaseConnection, database: string, request: { table: string; count: number }): Promise<WorkWriteStep> {
    const { table, count } = workImportInput.parse(request);
    const target: ImportTarget = { database, table, mode: 'existing' };
    const schema = await driver.getDataWriter().inspectTarget(target);
    if (!schema.exists || !schema.writeCapabilities.append.supported) throw new Error('Unsupported target');
    const fields = schema.columns.filter(c => !c.hasDefault && (!c.nullable || /^(?:name|full_name|e_?mail|created_at)$/i.test(c.name)));
    if (!fields.length || validateTargetCoverage(schema, mapping(fields)).length) throw new Error('Missing required fields');
    const columns = fields.map(c => c.name);
    const rows = Array.from({ length: count }, (_, index) => {
        const token = randomBytes(6).toString('hex') + index.toString(36).padStart(2, '0');
        return fields.map(c => sample(c, token, index));
    });
    // Persist the exact values shown for approval. The SQL is a parameterized preview only.
    const [step] = await compileWorkWrites(driver, { connectionId: driver.config.id, database, operations: [{ kind: 'insert', table, columns, rows }] });
    return { ...step, append: { table, columns, schemaHash: fingerprint(schema) } };
}

export async function executeWorkImport(driver: BaseConnection, database: string, step: WorkWriteStep, signal: AbortSignal, onSubmit?: () => void) {
    const spec = step.append;
    if (!spec || !step.estimate || !spec.columns.length || step.params.length !== spec.columns.length * step.estimate) throw new Error('WORK_METADATA_CHANGED');
    const target: ImportTarget = { mode: 'existing', table: spec.table, database };
    const writer = driver.getDataWriter();
    const schema = await writer.inspectTarget(target);
    if (!schema.exists || fingerprint(schema) !== spec.schemaHash || !schema.writeCapabilities.append.supported) throw new Error('WORK_METADATA_CHANGED');
    const fields = schema.columns.filter(c => spec.columns.includes(c.name));
    if (fields.length !== spec.columns.length || fields.some((c, i) => c.name !== spec.columns[i])) throw new Error('WORK_METADATA_CHANGED');
    const columns = fields.map(c => ({ name: c.name, type: c.importType === 'int64' ? 'bigint' : c.importType === 'float64' ? 'double' : c.importType }));
    const rows = Array.from({ length: step.estimate }, (_, i) => step.params.slice(i * columns.length, (i + 1) * columns.length));
    const metadata = { source: 'work-generated' };
    const dataSource: DataSource = {
        schema: createDataSchema(columns),
        metadata,
        rowCount: rows.length,
        async open(options) {
            return rowDataStream({ ...options, columns, rows, metadata, rowCount: rows.length });
        },
    };
    const batchSize = Math.min(100, rows.length);
    return auditWorkImport(driver, step.sql, async () => {
        onSubmit?.();
        const result = await writer.write({
            signal,
            batchSize,
            dataSource,
            plan: {
                target,
                mode: 'append',
                columns: mapping(fields),
                batchSize,
                sourceSchemaHash: datasetSchemaHash(dataSource),
                transform: { version: TRANSFORM_VERSION, operations: [] },
            },
            onProgress(event) {
                if (event.phase === 'committing' && event.rowsWritten !== rows.length) throw new Error('Unexpected import size');
            },
        });
        if (result.insertedRows !== rows.length) throw new PartialWriteError('Unexpected committed count', result.insertedRows, result.batches);
        return { affected: result.insertedRows, warnings: undefined };
    });
}
