import type { ReportEvidenceGroup, ReportLayouts, WorkVisual } from '@dory/shared/types/work-document';
import { Marked, type Token } from 'marked';

export const markdownParser = new Marked({ gfm: true, breaks: false });
export function workReferences(markdown: string) {
    const visuals = new Set<string>();
    const evidence = new Set<string>();
    const evidenceGroups = new Set<string>();
    const invalid: string[] = [];
    markdownParser.walkTokens(markdownParser.lexer(markdown), token => {
        if (token.type === 'text' && !token.tokens && token.text.includes('dory://')) invalid.push(token.text);
        if (token.type !== 'image' && token.type !== 'link') return;
        const href = token.href;
        if (!href.startsWith('dory:')) return;
        const match = /^dory:\/\/(visual|evidence|evidence-group)\/([a-zA-Z0-9_-]+)$/.exec(href);
        if (!match || (match[1] === 'visual' && token.type !== 'image') || (match[1] !== 'visual' && token.type !== 'link')) invalid.push(href);
        else (match[1] === 'visual' ? visuals : match[1] === 'evidence-group' ? evidenceGroups : evidence).add(match[2]);
    });
    return { visuals: [...visuals], evidence: [...evidence], evidenceGroups: [...evidenceGroups], invalid };
}
/** A visual can stay on an explicitly authored dashboard or slide after its MDX tag is removed.
 * Only real component identifiers are considered. A stale placement never authorizes an artifact. */
export function standaloneVisualIds(layouts?: ReportLayouts) {
    const ids = new Set<string>();
    for (const item of [...(layouts?.dashboard ?? []), ...(layouts?.slides ?? [])]) {
        const id = /^v_0_([a-zA-Z0-9_-]{1,100})$/.exec(item.id)?.[1];
        if (id) ids.add(id);
    }
    return ids;
}
export function referencedEvidence(markdown: string, visuals: WorkVisual[], groups: ReportEvidenceGroup[] = [], layouts?: ReportLayouts) {
    const refs = workReferences(markdown);
    if (refs.invalid.length)
        throw new Error(
            'WORK_REFERENCE_INVALID: Invalid report reference: ' +
                refs.invalid[0] +
                '. Use [Source](dory://evidence/ARTIFACT_ID) or ![Title](dory://visual/VISUAL_ID). Knowledge sources are recorded separately; do not use knowledge URLs or footnotes in the body.',
        );
    if (new Set(visuals.map(v => v.id)).size !== visuals.length) throw new Error('Visual IDs must be unique.');
    const ids = new Set(refs.evidence);
    for (const id of refs.evidenceGroups) {
        const group = groups.find(item => item.id === id);
        if (!group?.references.length) throw new Error('Missing evidence group: ' + id);
        for (const reference of group.references) ids.add(reference.artifactId);
    }
    for (const id of refs.visuals) {
        const visual = visuals.find(v => v.id === id);
        if (!visual) throw new Error('Unknown visual: ' + id);
        ids.add(visual.evidenceId);
    }
    const retained = standaloneVisualIds(layouts);
    const selected = visuals.filter(visual => refs.visuals.includes(visual.id) || retained.has(visual.id));
    for (const visual of selected) ids.add(visual.evidenceId);
    return { ids: [...ids], visuals: selected };
}

// Compare Markdown semantics before allowing a rich-text round trip. Formatting
// normalization is fine, dropping unsupported source is not.
export function markdownSemantics(markdown: string): string {
    const normalize = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.filter(item => !(item && typeof item === 'object' && 'type' in item && item.type === 'space')).map(normalize);
        if (!value || typeof value !== 'object') return value;
        const token = value as Token & Record<string, unknown>;
        return Object.fromEntries(
            Object.keys(token)
                .sort()
                .filter(key => !['raw', 'links', 'escaped'].includes(key) && !(key === 'text' && Array.isArray(token.tokens)))
                .map(key => [key, normalize(token[key])]),
        );
    };
    return JSON.stringify(normalize(markdownParser.lexer(markdown)));
}
export function hasUnsupportedMarkdown(markdown: string): boolean {
    let unsupported = false;
    markdownParser.walkTokens(markdownParser.lexer(markdown), token => {
        if (token.type === 'html' || (token.type === 'list_item' && token.task) || (token.type === 'image' && !token.href.startsWith('dory://visual/'))) unsupported = true;
        if (token.type === 'table' && token.align.some(Boolean)) unsupported = true;
    });
    return unsupported;
}
