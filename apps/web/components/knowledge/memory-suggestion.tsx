'use client';

import type { MemorySuggestion } from '@dory/shared/types/knowledge-memory';

import { CandidateCard } from './candidate-card';
import { useSourceCandidates } from './candidate-client';

export function SqlCandidate({ suggestion }: { suggestion: MemorySuggestion }) {
    const { candidateId, sourceKey, connectionId } = suggestion;
    const bySource = useSourceCandidates(sourceKey && candidateId ? [sourceKey] : []);
    const candidate = sourceKey && bySource.get(sourceKey)?.find(item => item.id === candidateId && item.connectionId === connectionId);
    return candidate ? <CandidateCard key={candidate.id} candidate={candidate} /> : null;
}
