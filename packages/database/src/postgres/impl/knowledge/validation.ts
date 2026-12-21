import type { KnowledgeSourceFormat } from '../../schemas/knowledge';

export const KNOWLEDGE_SOURCE_MAX_BYTES = 10_000_000;

export function validateKnowledgeSource(fileName: string, contentText: string) {
    const normalizedName = fileName.trim();
    if (!normalizedName || normalizedName.includes('/') || normalizedName.includes('\\') || normalizedName.includes('\0')) throw new Error('Enter a valid file name.');
    const extension = normalizedName.split('.').pop()?.toLowerCase();
    const format: KnowledgeSourceFormat | undefined =
        extension === 'md' || extension === 'markdown' ? 'markdown' : extension === 'yaml' || extension === 'yml' ? 'yaml' : extension === 'txt' ? 'text' : undefined;
    if (!format) throw new Error('Only Markdown, YAML, and TXT files are supported.');
    const byteSize = Buffer.byteLength(contentText, 'utf8');
    if (byteSize > KNOWLEDGE_SOURCE_MAX_BYTES) throw new Error('Knowledge source files must be 10 MB or smaller.');
    return { fileName: normalizedName, format, contentText, byteSize };
}
