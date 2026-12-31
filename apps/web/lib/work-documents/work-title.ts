import type { DBService } from '@dory/database';
import type { ChatSessionRecord } from '@dory/shared';

// The status belongs to the current turn. Model-generated titles outlive it.
function stripApprovalSuffix(title: string) {
    return title.replace(/\s*[(（]\s*(?:待审批|等待审批|待审核|pending approval|awaiting approval|承認待ち|pendiente de aprobación)\s*[)）]\s*$/i, '');
}

export function displayWorkTitle(session: Pick<ChatSessionRecord, 'title' | 'metadata'>) {
    const { title, metadata } = session;
    return title && metadata?.workTitleSource === 'agent' ? stripApprovalSuffix(title) || null : title;
}

export async function completeAgentWorkTitle(
    repository: Pick<DBService['chat'], 'claimWorkTitle' | 'finishWorkTitle'>,
    owner: { organizationId: string; userId: string; sessionId: string },
    generate: () => Promise<string>,
) {
    if (!(await repository.claimWorkTitle(owner))) return;
    let title: string | null = null;
    try {
        const firstLine = (await generate())
            .replace(/^[\s#`"'“”]+|[\s`"'“”]+$/g, '')
            .split('\n')[0]
            .trim();
        title = stripApprovalSuffix(firstLine).slice(0, 80) || null;
    } catch {
        // Title failure must not fail the work or expose the original prompt as its title.
    }
    await repository.finishWorkTitle(owner, title);
}
