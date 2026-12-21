/** Private suggestion. The model can describe evidence but cannot pick a destination or save. */
export type KnowledgeProposalDraft = {
    kind: 'metric' | 'usage';
    itemIndex: number;
    title: string;
    definition: string;
    conditions: string;
    exceptions: string;
    basis: string;
    inferred: boolean;
    fields: string[];
    comparisons?: {
        knowledgeModelId: string;
        sourceId: string;
        revision: number;
        relation: 'duplicate' | 'complement' | 'conflict' | 'alternative';
        quote: string;
    }[];
};

export type ProposalTarget = { id: string; name: string };
export type ProposalReceipt = { knowledgeModelId: string; sourceId: string; revision: number };
export type KnowledgeProposal = {
    id: string;
    status: 'pending' | 'saved' | 'dismissed';
    payload: KnowledgeProposalDraft;
    targets: ProposalTarget[];
    receipt?: ProposalReceipt;
    canIncludeSql: boolean;
    connectionId: string;
    connectionName: string;
    canCreate: boolean;
};
export type ProposalResponse = {
    status: 'waiting' | 'queued' | 'running' | 'skipped' | 'failed' | 'ready';
    error?: string | null;
    canWrite: boolean;
    proposals: KnowledgeProposal[];
};
export type ProposalReview = {
    id: string;
    knowledgeModelId: string;
    sourceId?: string;
    fileName: string;
    contentText: string;
    includeSql: boolean;
};
export type ProposalPreview = {
    token: string;
    expectedRevision: number | null;
    sql: string | null;
    previousText: string | null;
    duplicateId: string | null;
    candidates: {
        id: string;
        fileName: string;
        revision: number | null;
        editable: boolean;
        relation: 'duplicate' | 'complement' | 'conflict' | 'alternative' | 'related';
        excerpt: string;
    }[];
};
