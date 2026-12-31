export type MergeTarget = {
    id: string;
    name: string;
    sharedEntry: boolean;
    documents: { id: string; fileName: string; path: string }[];
};

export type MergeSelection = {
    id: string;
    revision: number;
    knowledgeModelId: string;
    sourceId: string | null;
    fileName: string;
};

export type MergePreview = {
    previousText: string;
    contentText: string;
    expectedRevision: number | null;
    token: string;
    conflict: boolean;
    manual: boolean;
    sharedEntry: boolean;
};

export type MergeReceipt = { knowledgeModelId: string; sourceId: string; revision: number };
