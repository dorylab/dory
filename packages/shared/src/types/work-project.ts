export type WorkProjectDraft = {
    name: string;
    instructions: string;
    connectionIds: string[];
    databasesByConnection: Record<string, string[]>;
    knowledgeModelIds: string[];
};

export type WorkProject = WorkProjectDraft & {
    id: string;
    revision: number;
    pinnedAt?: string | null;
    createdAt: string;
    updatedAt: string;
};
