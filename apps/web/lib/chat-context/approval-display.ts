import type { UIMessage } from 'ai';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import type { WorkWriteBatchStatus, WorkWriteStep } from '@dory/shared/types/work-write';

// Exact templates shipped before approvalNotice. Never infer state or redact a
// model answer from keywords. These strings are only hidden beside a receipt.
const legacyNotices = new Set([
    'The change was submitted for approval. It had not run at submission. Review the Work card for its current status.',
    '审批申请已提交，提交时尚未执行写入。请在 Work 卡片中核对操作。',
    'Se solicitó la aprobación del cambio. Aún no se había ejecutado al enviar la solicitud. Consulta su estado en la tarjeta de Work.',
    '承認を申請しました。申請時点では書き込まれていません。Work のカードで状態を確認してください。',
]);

export function isApprovalNotice(message: UIMessage) {
    if (message.role !== 'assistant') return false;
    const text = message.parts.filter(part => part.type === 'text');
    if (text.length !== 1) return false;
    return (message.metadata as { approvalNotice?: boolean } | undefined)?.approvalNotice === true || legacyNotices.has(text[0].text.trim());
}

export type VisibleApproval = { id: string; status: WorkWriteBatchStatus };

// A hidden sibling, independent interruption or report must retain its summary.
export function explainsCompletion(completion: ChatCompletion, items: VisibleApproval[], total: number, approvalFailure = false) {
    if (!items.length || items.length !== total || completion.report || completion.canContinue || !completion.unfinished.length) return false;
    const reasons = new Set<string>();
    for (const { status } of items) {
        if (status === 'pending' || status === 'running') reasons.add('APPROVAL_PENDING');
        if (status === 'rejected') reasons.add('APPROVAL_REJECTED');
        if (approvalFailure && status === 'failed') reasons.add('TOOL_FAILED');
        if (status === 'expired') reasons.add('APPROVAL_EXPIRED');
        if (status === 'unknown') reasons.add('WRITE_UNCONFIRMED');
    }
    if (completion.status === 'aborted' && !items.every(item => item.status === 'rejected')) return false;
    return completion.unfinished.every(reason => reasons.has(reason));
}

export function stepStatus(step: WorkWriteStep, batch: WorkWriteBatchStatus) {
    if (step.status === 'running' && batch === 'unknown') return 'unknown';
    if (step.status) return step.status;
    if (batch === 'running') return 'queued';
    if (batch === 'pending') return 'pending';
    if (batch === 'success') return 'success';
    return 'skipped';
}

// Remove SQL quoting only for simple identifiers. Preserve escaped characters,
// spaces and embedded dots exactly as shown by the SQL compiler.
export function displayWriteTable(name: string) {
    return name.replace(/(?:^|(?<=\.))(["\x60])([\p{L}_][\p{L}\p{N}_]*)\1(?=\.|$)/gu, '$2');
}

export function originalWriteText(user: UIMessage | undefined) {
    if (user?.role !== 'user') return '';
    return user.parts
        .filter(part => part.type === 'text')
        .map(part => part.text)
        .join('\n')
        .trim();
}
