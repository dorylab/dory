export type KnowledgeTableSchema = {
    coverage: 'complete' | 'partial';
    origin: 'declared' | 'sampled' | 'unknown';
    access: string;
    columns: { name: string; type: string; nullable?: boolean }[];
};

export type KnowledgeTableObservation = { database: string; name: string; schema: KnowledgeTableSchema };
export type KnowledgeInspection = {
    baseline: KnowledgeTableObservation[];
    current: KnowledgeTableObservation[];
    partial: boolean;
};
export type KnowledgeFieldChange = {
    database: string;
    table: string;
    field: string;
    kind: 'added' | 'removed' | 'changed' | 'unknown';
    before?: string;
    after?: string;
};
export type KnowledgeInspectionStatus = {
    connectionId: string;
    daily: boolean;
    checkedAt: string | null;
    state: 'checking' | 'partial' | 'unavailable' | 'paused' | 'ready';
    changes: { sourceId: string | null; fileName: string | null; fields: KnowledgeFieldChange[] }[];
};

export type SchemaEvidence = {
    database: string;
    tables: { name: string; digest: string; schema?: KnowledgeTableSchema }[];
    references: { kind: 'document' | 'query'; id: string }[];
};

export type GeneratedDocument = { fileName: string; contentText: string; evidence: SchemaEvidence };
export type DocumentTopic = { name: string; documents: GeneratedDocument[] };
export type SignedDraftFile = GeneratedDocument & { proof: string };
export type DocumentDraft = { topics: { name: string; documents: SignedDraftFile[] }[]; failedTables: string[] };
export type CreatedDocument = { folderId: string; id: string };

export type DocumentGenerationInput = {
    knowledgeModelId: string;
    connectionId: string;
    database: string;
    tables: string[];
    prompt: string;
    documentIds: string[];
    queryIds: string[];
    locale: 'zh' | 'en' | 'ja' | 'es';
};
export type DocumentGenerationStatus = 'queued' | 'running' | 'ready' | 'failed' | 'saved';
export type DocumentGenerationPhase = 'queued' | 'reading' | 'organizing' | 'validating' | 'ready' | 'failed' | 'saved';
export type DocumentGenerationTask = {
    id: string;
    knowledgeModelId: string;
    modelName: string;
    database: string;
    folderId: string | null;
    folderName: string | null;
    status: DocumentGenerationStatus;
    phase: DocumentGenerationPhase;
    completedTables: number;
    totalTables: number;
    error: string | null;
    createdAt: string;
    updatedAt: string;
    documents: CreatedDocument[];
};
export type DocumentGenerationTaskDetail = DocumentGenerationTask & {
    input: DocumentGenerationInput;
    draft: DocumentDraft | null;
};
