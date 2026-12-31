import { pluginWriteInput, singleRecordValues } from '@dory/app-host/work-agent';
import { tool } from 'ai';
import { verifyPluginWrite } from './work-plugin-verification';
import { reviewable } from './work-action-approval';
import { directWorkChange } from './work-change';
import { compileWorkWrites, executeWorkStep, workImportInput, workWriteInput } from '@dory/drivers/work-writes';
import { newEntityId } from '@dory/shared/id';
import type { WorkWriteBatchStatus, WorkWriteChoice, WorkWriteStep } from '@dory/shared/types/work-write';
import { requiresPluginApproval, ownerOf, writeAccess, type WriteContext } from './work-write-access';
import { workTurnMode } from './work-write-mode';
import { PartialWriteError } from '@dory/import';
import { executeWorkImport, planRandomImport, randomImportRequest, requestedInsertCount } from './work-import';
import { runWithSqlAudit } from './sql-audit';

type Turn = { requestId: string; workId: string; messageId: string };
type Batch = NonNullable<Awaited<ReturnType<WriteContext['db']['chat']['writes']['claim']>>>;
const summary = ({ kind, table, status, estimate, affected, warnings, reason, verification, pluginMethod }: WorkWriteStep) => ({
    kind,
    table,
    status,
    estimate,
    affected,
    warnings,
    reason,
    ...(pluginMethod && { operation: pluginMethod.replace(/^workWrite_/, ''), verification }),
});
async function record(ctx: WriteContext, batch: Batch, status: WorkWriteBatchStatus) {
    await ctx.db.works.recordEvent({
        ...ownerOf(ctx),
        eventId: 'write_' + batch.id,
        workId: batch.workId,
        connectionId: batch.connectionId,
        toolName: batch.steps[0]?.kind === 'plugin' ? 'pluginWrite' : 'workWrite',
        status: status === 'running' || status === 'pending' ? 'running' : status === 'success' ? 'success' : 'error',
        inputSummary: { batchId: batch.id, requestId: batch.requestId, database: batch.database },
        outputSummary: { status, steps: batch.steps.map(summary) },
    });
}

async function duplicateProposal(ctx: WriteContext, turn: Turn, revision: string, target: { connectionId: string; database: string }) {
    const prior = await ctx.db.chat.writes.receipt(ownerOf(ctx), revision, turn.messageId, target.connectionId, target.database);
    return { status: 'duplicate', id: prior?.id, originalStatus: prior?.status ?? 'unknown', instruction: 'Already proposed. Do not repeat. Check the Work card.' };
}

export function writeFailure(error: unknown): 'unknown' | 'failed' {
    if (error instanceof Error && error.message === 'WORK_METADATA_CHANGED') return 'failed';
    const code = String((error as { code?: string })?.code ?? '');
    // A server response indicating a statement error is conclusive. Losing the
    // response after submit is not, even when the caller stopped waiting.
    return /^(ER_(?!QUERY_INTERRUPTED|SERVER_SHUTDOWN)|SQLITE_(CONSTRAINT|READONLY|ERROR)|22...$|23...$|42...$)/.test(code) ? 'failed' : 'unknown';
}

export function workWriteService(resolveAccess: typeof writeAccess = writeAccess) {
    async function decideWrite(ctx: WriteContext, id: string, approve: boolean, automaticRevision?: string) {
        const repo = ctx.db.chat.writes;
        const { state, plugins } = await resolveAccess(ctx);
        const manualInFull =
            !automaticRevision &&
            state.mode === 'full' &&
            state.revision &&
            (await repo.list(ownerOf(ctx), state.revision)).some(
                b => b.id === id && b.status === 'pending' && (b.approvalOnly ? state.approvalOnlyRequestId === b.requestId : requiresPluginApproval(b, plugins)),
            );
        if (!state.revision || (automaticRevision ? automaticRevision !== state.revision || state.mode !== 'full' : state.mode !== 'ask' && !manualInFull))
            throw new Error('Authorization expired.');
        const batch = await repo.claim(ownerOf(ctx), id, state.revision, approve, Boolean(automaticRevision));
        if (!batch) throw new Error('Write expired or already processed.');
        if (!approve) {
            await record(ctx, batch, 'rejected');
            return { status: 'rejected' };
        }
        let status: WorkWriteBatchStatus = 'success';
        for (const [index, step] of batch.steps.entries()) {
            let submitted = false;
            try {
                await record(ctx, batch, 'running');
                step.status = 'running';
                await repo.progress(id, batch.steps, 'running');
                const current = await resolveAccess(ctx, { expectedRevision: batch.revision });
                if (current.state.revision !== batch.revision || current.state.mode === 'read' || ctx.req.signal.aborted) throw new Error('Write access changed.');
                if (batch.approvalOnly && (automaticRevision || current.requestId !== batch.requestId || current.state.approvalOnlyRequestId !== batch.requestId))
                    throw new Error('Approval no longer belongs to this request.');
                if (automaticRevision && (current.requestId !== batch.requestId || workTurnMode(current.state, batch.requestId) !== 'full')) throw new Error('Approval required.');
                if (step.kind === 'plugin') {
                    const target = current.plugins.find(t => t.key === batch.target && t.database === batch.database && t.connectionId === batch.connectionId);
                    const args = step.params[0];
                    if (!target || typeof args !== 'string' || current.requestId !== batch.requestId || batch.steps.length !== 1) throw new Error('Write access changed.');
                    submitted = true;
                    const method = step.pluginMethod ?? step.table;
                    step.affected = (await target.execute(method, args, ctx.req.signal)).affected;
                    step.verification = { status: 'checking' };
                } else {
                    const target = current.targets.find(item => item.key === batch.target && item.database === batch.database && item.connectionId === batch.connectionId);
                    if (!target) throw new Error('Write access changed.');
                    const queryId = 'write_' + batch.id + '_' + index;
                    // Only count a write as submitted after metadata checks have passed.
                    // A database error alone cannot prove that no rows were committed.
                    const onSubmit = () => {
                        ctx.req.signal.throwIfAborted();
                        submitted = true;
                    };
                    const outcome = await runWithSqlAudit(
                        {
                            organizationId: ctx.organizationId,
                            userId: ctx.userId,
                            source: 'ai_analysis',
                            connectionId: target.connectionId,
                            identityId: target.identityId,
                            databaseName: batch.database,
                            queryId,
                            extraJson: { workWriteBatchId: batch.id, workId: batch.workId, requestId: batch.requestId, statementIndex: index },
                        },
                        () =>
                            step.append
                                ? executeWorkImport(target.driver, batch.database, step, ctx.req.signal, onSubmit)
                                : executeWorkStep(target.driver, batch.database, step, queryId, onSubmit),
                    );
                    Object.assign(step, outcome);
                    if (step.kind === 'insert' && step.affected !== undefined && step.affected !== step.estimate) throw new Error('Unexpected affected count');
                }
                step.status = 'success';
            } catch (error) {
                if (error instanceof PartialWriteError) step.affected = error.committedRows;
                status = submitted ? writeFailure(error) : 'failed';
                step.status = status;
                if (!submitted && step.affected === undefined) step.notSubmitted = true;
                step.reason = !submitted
                    ? error instanceof Error && error.message === 'WORK_METADATA_CHANGED'
                        ? 'metadata'
                        : 'access'
                    : status === 'unknown'
                      ? 'unknown'
                      : 'database';
                break;
            }
            await repo.progress(id, batch.steps, 'running');
        }
        await repo.progress(id, batch.steps, status);
        const step = batch.steps[0];
        if (status === 'success' && step?.kind === 'plugin' && step.affected !== undefined && typeof step.params[0] === 'string') {
            // Success and the affected count are durable before any model or read failure.
            const method = step.pluginMethod ?? step.table;
            const args = step.params[0];
            step.verification = await verifyPluginWrite(ctx, method, step.affected, async signal => {
                signal.throwIfAborted();
                const current = await resolveAccess(ctx, { expectedRevision: batch.revision });
                const target = current.plugins.find(t => t.key === batch.target && t.database === batch.database && t.connectionId === batch.connectionId);
                if (!target || current.requestId !== batch.requestId || current.state.mode !== state.mode || current.state.revision !== batch.revision) return 'inconclusive';
                return target.verify(method, args, signal);
            }).catch(() => ({ status: 'inconclusive' as const }));
            await repo.finishVerification(id, step.verification);
        }
        await record(ctx, batch, status);
        return { status, id, steps: batch.steps.map(summary) };
    }

    async function prepareWorkWriteTurn(ctx: WriteContext, requestId: string, initial?: WorkWriteChoice, approvalOnly = false, retryWriteRequestId?: string) {
        const repo = ctx.db.chat.writes;
        const previous = await repo.session(ownerOf(ctx));
        const retry = retryWriteRequestId !== undefined;
        if (
            retry &&
            (!retryWriteRequestId ||
                retryWriteRequestId === requestId ||
                !previous ||
                previous.mode === 'read' ||
                (initial && initial.mode !== previous.mode) ||
                (initial?.policyRevision !== undefined && initial.policyRevision !== previous.policyRevision) ||
                (initial?.targets && JSON.stringify(initial.targets.slice().sort()) !== JSON.stringify(previous.targets)) ||
                !(await repo.editableRequestIds(ownerOf(ctx), previous.revision, [retryWriteRequestId])).includes(retryWriteRequestId))
        )
            return null;
        // A stale composer may reduce its own privileges, never silently upgrade them.
        const reduced = initial?.mode === 'read' || (initial?.mode === 'ask' && previous?.mode === 'full');
        const choice = !previous || (reduced && previous.mode !== initial?.mode) ? initial : undefined;
        const { state, targets, plugins } = await resolveAccess(ctx, {
            requestId,
            choice,
            ...(retry && { retryWriteRequestId, expectedRevision: previous?.revision }),
        });
        const { revision } = state;
        if (retry && (state.approvalOnlyRequestId !== requestId || revision !== previous?.revision)) return null;
        const mode = workTurnMode(state, requestId);
        // A request to wait for approval must never trigger an automatic write, even
        // in Full access. Preserve the saved mode and withhold the grant for this turn.
        if (mode === 'read' || !revision || (approvalOnly && mode !== 'ask')) return null;
        // Resolve the mode before building any Work tools, then bind it to the run once it exists.
        return (workId: string, messageId: string, text = '', singleSource = true) => {
            const database = targets.length ? databaseTool(ctx, { workId, messageId, requestId }, mode, revision, targets, text, singleSource) : undefined;
            const plugin = plugins.length ? pluginTool(ctx, { workId, messageId, requestId }, mode, revision) : undefined;
            return { grant: { mode, revision, req: ctx.req }, database, plugin };
        };
    }

    function pluginTool(ctx: WriteContext, turn: Turn, mode: 'ask' | 'full', revision: string) {
        const description =
            'Submit one explicitly requested plugin change per connection each turn. Use insert, update or delete as advertised by pluginSource describe. Use the exact table from listTables and follow the advertised ID and version requirements. ' +
            singleRecordValues +
            ' For older drivers use the exact advertised method and arguments. ' +
            (mode === 'ask' ? 'Wait for approval in Work.' : 'Drivers with approval set to always require user confirmation even in full mode.');
        const execute = async (raw: unknown) => {
            try {
                const { connectionId, method, args } = pluginWriteInput.parse(raw);
                const current = await resolveAccess(ctx, { expectedRevision: revision });
                const target = current.plugins.find(t => t.connectionId === connectionId);
                if (
                    !target ||
                    current.requestId !== turn.requestId ||
                    workTurnMode(current.state, turn.requestId) !== mode ||
                    current.state.revision !== revision ||
                    ctx.req.signal.aborted
                )
                    throw new Error('Inactive turn.');
                const params: Record<string, unknown> = JSON.parse(args);
                if ((method === 'insert' || method === 'update') && Array.isArray(params?.values)) {
                    const [record] = params.values;
                    const retryable = params.values.length === 1 && record !== null && typeof record === 'object' && !Array.isArray(record);
                    return {
                        status: 'denied' as const,
                        retryable,
                        error: { code: 'INVALID_INPUT', message: singleRecordValues },
                        instruction: retryable
                            ? 'Nothing submitted. Retry with the single record as values, removing only the outer array. Keep the target and fields unchanged.'
                            : 'Nothing submitted. Do not split a batch or select a record. Ask the user to specify one record.',
                    };
                }
                await target.validate(method, args, ctx.req.signal);
                // Show exactly the canonical JSON that will be sent to the driver.
                if (!reviewable(params)) throw Error('Sensitive parameters');
                const name = params.table ?? params.index ?? params.collection;
                const table = [params.database, name]
                    .filter((s): s is string => typeof s === 'string' && !!s)
                    .join('.')
                    .slice(0, 512);
                const steps: WorkWriteStep[] = [{ kind: 'plugin', pluginMethod: method, table, sql: '', params: [JSON.stringify(params)] }];
                const batch = await ctx.db.chat.writes.propose({
                    ...turn,
                    sessionId: ctx.sessionId,
                    id: newEntityId(),
                    target: target.key,
                    connectionId,
                    connection: target.connection,
                    database: target.database,
                    revision,
                    steps,
                    status: 'pending',
                });
                if (!batch) return await duplicateProposal(ctx, turn, revision, target);
                await record(ctx, batch, 'pending');
                if (mode === 'full' && !target.requiresApproval) return await decideWrite(ctx, batch.id, true, revision);
                return { status: 'pending', id: batch.id, instruction: 'No change executed. Await user approval in Work. End this turn.' };
            } catch {
                return { status: 'unavailable', instruction: 'Check the Work card and source. Do not retry or claim success.' };
            }
        };
        return { description, execute, definition: tool({ description, inputSchema: pluginWriteInput, execute }) };
    }

    function databaseTool(
        ctx: WriteContext,
        turn: Turn,
        mode: 'ask' | 'full',
        revision: string,
        targets: Awaited<ReturnType<typeof writeAccess>>['targets'],
        text: string,
        singleSource: boolean,
    ) {
        const repo = ctx.db.chat.writes;
        const request = randomImportRequest(text);
        const expected = requestedInsertCount(text);
        const destinationTarget = singleSource && targets.length === 1 ? targets[0] : undefined;
        const change = destinationTarget && !request ? directWorkChange(text) : null;
        const dialect = destinationTarget?.driver.config.type;
        const defaultSchema = dialect === 'postgres' ? 'public' : dialect === 'duckdb' ? 'main' : destinationTarget?.database;
        const mismatch = (message: string) => ({
            status: 'denied' as const,
            ok: false,
            retryable: true,
            error: { code: 'INVALID_INPUT', message },
            instruction: 'Nothing submitted. Correct only the mismatched arguments using the current user request. Do not change the target or invent values.',
        });
        const submit = async (raw: unknown) => {
            try {
                const input = request ? null : workWriteInput.parse(raw);
                if (
                    change &&
                    input &&
                    (input.operations.length !== 1 ||
                        !defaultSchema ||
                        !change.matches(input.operations[0], defaultSchema) ||
                        input.connectionId !== destinationTarget?.connectionId ||
                        input.database !== destinationTarget.database)
                )
                    return mismatch('The operation, table, column names, value types or conditions differ from the exact request.');
                if (request) {
                    const args = workImportInput.parse(raw);
                    if (!destinationTarget) return { status: 'denied', instruction: 'Select one writable database. Nothing submitted.' };
                    if (args.table !== request.table || args.count !== request.count) return mismatch('Use the requested table and count: ' + JSON.stringify(request));
                }
                if (
                    input &&
                    expected !== undefined &&
                    (input.operations.some(op => op.kind !== 'insert') || input.operations.reduce((n, op) => n + (op.kind === 'insert' ? op.rows.length : 0), 0) !== expected)
                )
                    return mismatch(`Supply exactly ${expected} requested rows in one insert proposal.`);
                const current = await resolveAccess(ctx, { expectedRevision: revision });
                if (current.requestId !== turn.requestId || workTurnMode(current.state, turn.requestId) !== mode || current.state.revision !== revision || ctx.req.signal.aborted)
                    throw new Error('Inactive turn.');
                const target = current.targets.find(t => (input ? t.connectionId === input.connectionId && t.database === input.database : t.key === destinationTarget?.key));
                if (!target || !current.state.revision)
                    return { status: 'denied', instruction: 'This database is outside the verified writable scope or unsupported. No write submitted.' };
                if (change && change.kind !== 'createTable') {
                    const columns = await target.driver.describeTable(target.database, change.table);
                    if (!columns.length) return { status: 'unsupported', instruction: 'Table not found. Nothing submitted.' };
                }
                const steps = await (request ? planRandomImport(target.driver, target.database, request).then(step => [step]) : compileWorkWrites(target.driver, input)).catch(
                    () => null,
                );
                if (!steps)
                    return {
                        status: 'unsupported',
                        instruction: 'Nothing was submitted. Check identifiers, table metadata, conditions and driver support. Offer SQL for manual review only.',
                    };
                const batch = await repo.propose({
                    sessionId: ctx.sessionId,
                    ...turn,
                    id: newEntityId(),
                    target: target.key,
                    connectionId: target.connectionId,
                    connection: target.connection,
                    database: target.database,
                    revision: current.state.revision,
                    steps,
                    status: 'pending',
                });
                if (!batch) return await duplicateProposal(ctx, turn, revision, target);
                await record(ctx, batch, 'pending');
                if (mode === 'full') return await decideWrite(ctx, batch.id, true, batch.revision);
                return { status: 'pending', id: batch.id, steps: steps.map(summary), instruction: 'Awaiting the user in Work. No SQL has been executed. End this turn.' };
            } catch {
                return { status: 'unavailable', instruction: 'Do not retry. Verify the result in Work. If unsupported, provide review-only SQL for the editor.' };
            }
        };
        // A single proposal owns every chunk of an import. Parallel calls share its result.
        let pending: ReturnType<typeof submit> | undefined;
        let result: Awaited<ReturnType<typeof submit>> | undefined;
        const execute = async (raw: unknown) => {
            if (!request && !change) return submit(raw);
            const attempt = (pending ??= submit(raw));
            const outcome = await attempt;
            if (pending === attempt) {
                result = outcome;
                // Release only a rejected argument check, never a proposal or an uncertain write.
                if ('retryable' in outcome && outcome.retryable) pending = undefined;
            }
            return outcome;
        };
        const writeAnswer = () => {
            if (change) {
                const label = {
                    insert: '插入数据',
                    update: '更新数据',
                    delete: '删除数据',
                    createTable: '建表',
                    addColumn: '添加列',
                    renameColumn: '重命名列',
                    widenColumn: '扩长字段',
                    createIndex: '创建索引',
                    renameIndex: '重命名索引',
                }[change.kind];
                const action = change.table + ' 表的' + label + '操作';
                if (result?.status === 'pending') return action + '已提交审批，提交时尚未执行。';
                if (result?.status === 'success') {
                    const affected = 'steps' in result ? result.steps?.[0]?.affected : undefined;
                    return action + '已执行。' + (affected === undefined ? '' : '实际影响 ' + affected + ' 行。');
                }
                if (result?.status === 'denied' || result?.status === 'unsupported') return '无法核对目标表或操作参数，未提交写入。请检查表结构及请求内容。';
                return '未确认操作完成，请先核对操作卡和数据库。';
            }
            if (!request) return null;
            const { table, count } = request;
            const zh = /[一-龥]/.test(text);
            if (!destinationTarget) return zh ? '请先选择一个可写数据库，再提交随机导入请求。' : 'Select one writable database before importing.';
            if (!workImportInput.safeParse(request).success) return zh ? '单次随机导入支持 1 至 500 行。' : 'Request between 1 and 500 rows per import.';
            if (result?.status === 'denied')
                return zh ? '无法核对表名或行数，未提交导入。请检查导入参数。' : 'The table or row count could not be verified. No import was submitted.';
            if (result?.status === 'pending')
                return zh
                    ? `已提交向 ${table} 追加 ${count} 行随机数据的申请，等待审批。提交时尚未写入。`
                    : `Submitted ${count} generated rows for ${table} for approval. No rows were written at submission.`;
            const affected = result && 'steps' in result ? result.steps?.[0]?.affected : undefined;
            if (result?.status === 'success' && affected === count)
                return zh ? `已向 ${table} 插入 ${affected} 行随机数据。` : `Inserted ${affected} generated rows into ${table}.`;
            if (result?.status === 'unsupported')
                return zh ? '无法为该表安全生成数据，请检查表结构和必填字段。未提交写入。' : 'Cannot generate data for this schema. No write submitted.';
            return zh ? '未确认导入完成，请核对审批卡和数据库后再决定是否重试。' : 'Import not confirmed. Check the approval card and database before retrying.';
        };
        const connections = [...new Set(targets.map(target => target.connectionId))];
        const destination = destinationTarget
            ? ' The only writable destination is ' + JSON.stringify({ connectionId: destinationTarget.connectionId, database: destinationTarget.database }) + '.'
            : connections.length === 1
              ? ' The only writable connectionId is ' + JSON.stringify(connections[0]) + '.'
              : '';
        const description = request
            ? 'Append server-generated random test rows to an existing table. Supply only table and count exactly as requested. The server inspects the schema. ' +
              (mode === 'ask' ? 'Requires Work approval.' : 'Executes immediately.')
            : 'Submit user-requested database changes. One ordered operations array per connection and database. Use schema for PostgreSQL and DuckDB. WHERE is a non-empty list of column/value equalities joined with AND. Never supply SQL fragments.' +
              destination +
              (mode === 'ask' ? ' Wait for approval in the Work card.' : ' Authorized changes execute immediately.');
        return {
            execute,
            description,
            importOnly: Boolean(request),
            writeAnswer,
            hasWriteReceipt: () => result?.status === 'pending' || result?.status === 'success',
            changeDefinition:
                change && destinationTarget
                    ? tool({
                          description:
                              'Submit exactly one ' +
                              change.kind +
                              ' on ' +
                              change.table +
                              '. The server binds the selected database, checks the target and enforces permissions. Omit schema. Use integer for INT. Only VARCHAR needs length.',
                          inputSchema: change.schema,
                          execute: async (input: unknown) => execute({ connectionId: destinationTarget.connectionId, database: destinationTarget.database, operations: [input] }),
                      })
                    : null,
            mode,
            importDefinition: tool({ description, inputSchema: workImportInput, execute: async input => execute(input) }),
            definition: tool({ description, inputSchema: workWriteInput, execute: async input => execute(input) }),
        };
    }

    return { prepareWorkWriteTurn, decideWrite };
}
export const { prepareWorkWriteTurn, decideWrite } = workWriteService();
