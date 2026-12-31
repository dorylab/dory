import type { ChatMessageRecord } from '@dory/shared';
import type { DBService } from '@dory/database';
import { getChatCompletion } from '@/lib/ai/chat-response-state';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import type { Locale } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';
import { getChatResponseText } from '@/lib/agent-runs/chat-response';

// An approval request is a constraint on a turn, never a grant to execute a change.
// Ignore examples and quoted instructions. The SDK still has to call a real tool.
function prose(text: string) {
    return text
        .replace(/```[\s\S]*?(?:```|$)|`[^`]*`/g, '')
        .split(/\r?\n/)
        .filter(line => !/^\s*>/.test(line))
        .join('\n');
}

export function requestsWriteApproval(text: string) {
    return prose(text)
        .split(/[。！？!?；;，,\n]/)
        .some(clause => {
            if (
                /(?:不要|无需|不需要|如何|怎么|为什么|是否|解释|举例|示例|未能|失败|上次)|\b(?:don't|do not|without|how|why|explain|example|failed|previous)\b|説明|方法|例文|\b(?:cómo|explica|ejemplo)\b/i.test(
                    clause,
                )
            )
                return false;
            return /(?:提交|发起|申请|请求|等我|送交|提请).{0,12}审批|审批后再|\b(?:submit|send|request|wait for|ask for|require)\b.{0,64}\bapproval\b|承認(?:を|の申請を)(?:求め|お願い|依頼|申請|待)|\b(?:envía|enviar|solicita|solicitar|pide|espera)\b.{0,50}\baprobación\b/i.test(
                clause,
            );
        });
}

// This only controls buffering of a possible write response. Never use it to
// choose a tool, infer its operands, or decide whether the user authorized it.
export function mayRequestChange(text: string) {
    return /插入|导入|新增|创建|新建|删除|修改|更新|写入|添加|建表|变更|审批|追加|挿入|削除|承認|\b(?:insert|import|append|add|create|delete|modify|update|write|approval|insertar|crear|eliminar|actualizar|aprobación)\b/i.test(
        prose(text),
    );
}

export function claimsWorkApproval(text: string) {
    return prose(text)
        .split(/[。！？!?；;\n]/)
        .some(sentence => {
            if (/未提交|未能|无法|可以在|如何|\b(?:not|never|cannot|couldn't|example|how to)\b|まだ|未申請|\bno (?:he|se)\b/i.test(sentence)) return false;
            return /已提交审批|已.{0,18}提交.{0,12}审批|(?:查看|前往|在).{0,8}Work\s*(?:审批)?卡片.{0,15}审批|\b(?:submitted|sent|queued)\b.{0,60}\bfor (?:your )?approval\b|\b(?:review|approve|check)\b.{0,30}\bWork (?:approval )?card\b|承認を申請しました|承認待ちです|(?:enviado|enviada|he enviado).{0,40}(?:para|a) (?:su |tu )?aprobación/i.test(
                sentence,
            );
        });
}

type UnverifiedApproval = 'APPROVAL_NOT_SUBMITTED' | 'WRITE_UNCONFIRMED';

export function missingApproval(completion: ChatCompletion, code: UnverifiedApproval): ChatCompletion {
    return {
        ...completion,
        status: completion.status === 'completed' ? 'partial' : completion.status,
        unfinished: [...new Set([...completion.unfinished.filter(reason => reason !== 'APPROVAL_PENDING'), code])],
        canContinue: false,
    };
}

function approvalMessage(locale: Locale, request: string, code?: UnverifiedApproval) {
    const language = /[\u4e00-\u9fff]/.test(request) && !/[ぁ-ヿ]/.test(request) ? 'zh' : locale;
    if (code === 'WRITE_UNCONFIRMED') return translate(language, 'AgentRuns.Chat.Completion.reasons.WRITE_UNCONFIRMED');
    return translate(language, code ? 'Api.Chat.Errors.ApprovalNotSubmitted' : 'Api.Chat.ApprovalSubmitted');
}

type Owner = { organizationId: string; userId: string; sessionId: string };
type ReceiptReader = Pick<DBService['chat']['actions'], 'receipts'>;

// Restrict the evidence to the current request. A lookup failure is different
// from an empty result: the change might already have reached the database.
export async function verifyTurnApproval(reader: ReceiptReader, owner: Owner, requestId: string, request: string, locale: Locale) {
    const receipts = await reader.receipts(owner, [{ sessionId: owner.sessionId, requestId }]).catch(() => null);
    const error: UnverifiedApproval | undefined = !receipts ? 'WRITE_UNCONFIRMED' : !receipts.length ? 'APPROVAL_NOT_SUBMITTED' : undefined;
    const answer = error || receipts?.some(row => row.status === 'pending') ? approvalMessage(locale, request, error) : undefined;
    return { answer, error };
}

// Old text-only replies can predate receipt checks. Project the correction without
// rewriting history or inferring success from an unrelated turn in the same chat.
export async function verifyHistoricalApprovals(reader: ReceiptReader, owner: Owner, messages: ChatMessageRecord[], locale: Locale) {
    const byId = new Map(messages.map(message => [message.id, message]));
    const candidates = new Map<string, { request: string; completion: ChatCompletion; messageId: string }>();
    for (const message of messages) {
        const meta = message.metadata;
        if (message.role !== 'assistant' || !meta?.requestId || typeof meta.userMessageId !== 'string') continue;
        const completion = getChatCompletion(message);
        if (completion?.status !== 'completed' || completion.completed.length || completion.report) continue;
        const user = byId.get(meta.userMessageId);
        if (user?.role !== 'user' || !message.parts.every(part => ['text', 'step-start'].includes(part.type))) continue;
        const request = getChatResponseText(user.parts);
        if (requestsWriteApproval(request) && claimsWorkApproval(getChatResponseText(message.parts)))
            candidates.set(meta.requestId, { request, completion, messageId: message.id });
    }
    if (!candidates.size) return messages;
    const receipts = await reader.receipts(
        owner,
        Array.from(candidates.keys(), requestId => ({ sessionId: owner.sessionId, requestId })),
    );
    for (const receipt of receipts) candidates.delete(receipt.requestId);
    return messages.map((message): ChatMessageRecord => {
        const meta = message.metadata;
        const candidate = meta?.requestId && candidates.get(meta.requestId);
        if (!candidate || candidate.messageId !== message.id) return message;
        const { request } = candidate;
        const completion = missingApproval(candidate.completion, 'APPROVAL_NOT_SUBMITTED');
        return {
            ...message,
            parts: [{ type: 'text', text: approvalMessage(locale, request, 'APPROVAL_NOT_SUBMITTED') }],
            metadata: { ...meta, responseStatus: completion.status, completion },
        };
    });
}
