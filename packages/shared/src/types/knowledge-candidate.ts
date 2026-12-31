import type { KnowledgeTarget } from './knowledge-object';

export type Candidate = {
    id: string;
    text: string;
    revision: number;
    kind: 'object' | 'business' | 'preference';
    scope: 'object' | 'model' | 'unassigned' | 'personal';
    connectionId: string | null;
    target: KnowledgeTarget | null;
    knowledgeModelId: string | null;
    sourceModelId: string | null;
    origin: 'chat' | 'sql';
    sourceKeys: string[];
    createdAt: string;
    impact: 'result' | 'risk' | 'hint';
    status: 'pending' | 'ignored' | 'documented' | 'applied';
    muted: boolean;
    preferenceKey?: string | null;
};

export type CandidateChoice = 'use' | 'skip' | 'mute';
export type CandidateDecision = {
    workId: string;
    analysisId: string;
    knowledgeModelId: string | null;
    candidate: Candidate;
    choice: 'pending' | CandidateChoice;
};

export type CandidateCapture = Pick<Candidate, 'kind' | 'text' | 'target' | 'connectionId' | 'knowledgeModelId' | 'origin' | 'impact' | 'preferenceKey'> & {
    sourceKey: string;
};
export type CandidateUpdate = {
    id: string;
    expectedRevision: number;
    action: 'edit' | 'ignore' | 'associate' | 'apply' | 'remove';
    text?: string;
    knowledgeModelId?: string;
};
