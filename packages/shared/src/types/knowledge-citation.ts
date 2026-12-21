export type KnowledgeCitation = {
    ref: string;
    title: string;
    revision: string;
    /** Immutable edition, independent from the content hash (including after restore). */
    sourceVersion?: number;
    deepLink: string;
};

/** Only recorded on a successful SQL event after resolving the read for this turn. */
export type AppliedKnowledge = KnowledgeCitation & {
    sourceVersion: number;
    reason: string;
    requestId: string;
    messageId: string;
    workId: string;
    sessionId: string;
    setIndex: number;
    resultSetId: string;
    artifactId: string;
};
