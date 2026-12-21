export type ReportReference = { id: string; revision?: number; group?: string };
export type ChatTarget =
    | { kind: 'external'; url: string }
    | { kind: 'artifact'; id: string }
    | { kind: 'run' | 'work'; id: string }
    | { kind: 'report'; report: ReportReference }
    | { kind: 'knowledge'; knowledgeModelId: string; type: 'guide' | 'sources' | 'queries'; id: string; sourceVersion?: number; unversionedDocument?: boolean }
    | { kind: 'page'; path: string }
    | { kind: 'unavailable' };

type Scope = { organizationId: string; organization: string; location: string; desktop: boolean; report?: ReportReference };
const unavailable = { kind: 'unavailable' } as const;
export const isChatResourceId = (value: string | null): value is string =>
    !!value && value.length <= 512 && !/[\s/\\?#\u0000-\u001f]/.test(value) && value !== '.' && value !== '..';

// Bare references may appear in prose or a pasted message. Exclude chart and visual placeholders.
export function bareReferences(text: string) {
    return text.matchAll(/\bdory:\/\/(?:evidence(?:-group)?|artifacts|reports|agent-runs|work|knowledge|open)\b[/?][\w%:./?&=~+-]*[\w%~_-]/g);
}

function version(url: URL, name: string) {
    const values = url.searchParams.getAll(name);
    if (!values.length) return undefined;
    if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0]) || !Number.isSafeInteger(Number(values[0]))) throw new Error('Invalid version');
    return Number(values[0]);
}

// Only data identifiers survive resolution. Never navigate the application to a raw model-supplied URL.
export function chatTarget(href: string, scope: Scope): ChatTarget {
    if (!href || /[\u0000-\u001f\\]/.test(href) || href !== href.trim() || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(href)) return unavailable;
    try {
        const url = new URL(href, scope.location);
        if (url.username || url.password) return unavailable;
        const path = url.pathname.replace(/\/$/, '').split('/').slice(1).map(decodeURIComponent);
        if (url.protocol === 'dory:') {
            if (!href.startsWith('dory://') || url.port || url.hash || !path.every(isChatResourceId)) return unavailable;
            if (url.host === 'open' && !path.length && url.searchParams.size === 1) {
                const inner = url.searchParams.get('path');
                return inner?.startsWith('/') && !inner.startsWith('//') ? chatTarget(inner, scope) : unavailable;
            }
            const [id, type, item] = path;
            if (url.searchParams.has('publication') || (url.searchParams.has('sourceVersion') && !(url.host === 'knowledge' && type === 'sources'))) return unavailable;
            if (id && path.length === 1) {
                if (url.host === 'evidence' || url.host === 'artifacts') return { kind: 'artifact', id };
                if (url.host === 'evidence-group' && scope.report) return { kind: 'report', report: { ...scope.report, group: id } };
                if (url.host === 'reports') return { kind: 'report', report: { id, revision: version(url, 'revision') } };
                if (url.host === 'agent-runs') return { kind: 'run', id };
                if (url.host === 'work') return { kind: 'work', id };
            }
            if (url.host !== 'knowledge' || !id) return unavailable;
            if (type === 'guide' && path.length === 2) return { kind: 'knowledge', knowledgeModelId: id, type, id: 'guide' };
            if ((type === 'sources' || type === 'queries') && path.length === 3) {
                const sourceVersion = version(url, 'sourceVersion');
                return { kind: 'knowledge', knowledgeModelId: id, type, id: item, sourceVersion, unversionedDocument: type === 'sources' && !sourceVersion };
            }
            return unavailable;
        }
        if (!['https:', 'http:'].includes(url.protocol) || href.startsWith('//') || !/^(?:https?:\/\/|\/)/i.test(href)) return unavailable;
        const local = scope.desktop && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (url.origin !== new URL(scope.location).origin && !local) return { kind: 'external', url: url.href };
        const [org, section, id, sub, connection] = path;
        if (['chat', 'document', 'tab', 'file', 'query', 'source'].some(key => url.searchParams.getAll(key).length > 1)) return unavailable;
        if (url.searchParams.has('publication') || (url.searchParams.has('sourceVersion') && section !== 'knowledge')) return unavailable;
        if (!path.every(isChatResourceId) || (org !== scope.organization && org !== scope.organizationId)) return unavailable;
        if ((section === 'artifacts' || section === 'agent-runs') && id && (path.length === 3 || (path.length === 5 && sub === 'workspace' && connection))) {
            return { kind: section === 'artifacts' ? 'artifact' : 'run', id };
        }
        if (section === 'reports' && id && path.length === 3) return { kind: 'report', report: { id, revision: version(url, 'revision') } };
        if ((section === 'work' || section === 'data-agent') && path.length === 2) {
            const document = url.searchParams.get('document');
            if (url.searchParams.has('document') && !isChatResourceId(document)) return unavailable;
            if (isChatResourceId(document)) return { kind: 'report', report: { id: document, revision: version(url, 'revision') } };
            const chat = url.searchParams.get('chat');
            if (isChatResourceId(chat)) return { kind: 'work', id: chat };
            if (url.searchParams.has('chat') || url.searchParams.has('revision')) return unavailable;
        }
        if (section === 'knowledge' && id && path.length === 3) {
            const tab = url.searchParams.get('tab');
            const key = tab === 'documents' ? 'file' : tab === 'queries' ? 'query' : tab === 'sources' ? 'source' : null;
            const asset = key && url.searchParams.get(key);
            if (isChatResourceId(asset)) {
                const sourceVersion = version(url, 'sourceVersion');
                if (sourceVersion && (tab === 'queries' || (tab === 'documents' && asset === 'guide'))) return unavailable;
                return {
                    kind: 'knowledge',
                    knowledgeModelId: id,
                    type: tab === 'queries' ? 'queries' : tab === 'documents' && asset === 'guide' ? 'guide' : 'sources',
                    id: asset,
                    sourceVersion,
                    unversionedDocument: tab === 'documents' && asset !== 'guide' && !sourceVersion,
                };
            }
            if (url.searchParams.has('sourceVersion') || (key && url.searchParams.has(key))) return unavailable;
        }
        if (local && url.origin !== new URL(scope.location).origin) return unavailable;
        if (
            ['knowledge', 'reports', 'work', 'connections', 'artifacts', 'agent-runs', 'comparisons', 'settings', 'apps', 'query-audit', 'ai-usage', 'import'].includes(section) ||
            ['explorer', 'sql-console', 'chatbot', 'monitoring', 'privileges'].includes(id)
        ) {
            // Retain navigation context only, never a redirect, credentials or executable SQL.
            const destination = new URL('/' + [scope.organization, ...path.slice(1)].map(encodeURIComponent).join('/'), scope.location);
            for (const key of ['workId', 'tabId', 'sessionId', 'tab', 'database', 'schema', 'table']) {
                const value = url.searchParams.get(key);
                if (isChatResourceId(value)) destination.searchParams.set(key, value);
            }
            return { kind: 'page', path: destination.pathname + destination.search };
        }
    } catch {
        // Malformed escapes or invalid revisions must never fall back to a different version.
    }
    return unavailable;
}
