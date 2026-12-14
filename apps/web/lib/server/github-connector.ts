import 'server-only';

import { pathAncestors, selectionIndex, type SyncRule, type SyncEntry } from '@dory/shared/utils/knowledge-sync-selection';

import { KNOWLEDGE_SOURCE_MAX_BYTES } from '@dory/database/postgres/impl/knowledge';
import type { KnowledgeConnector } from '@dory/database/postgres/schemas';
import { installationToken } from './github-app';

const API = 'https://api.github.com';
const ACCEPT = 'application/vnd.github+json';

export type GitHubRepository = { id: string; fullName: string; defaultBranch: string; private: boolean };
type GitTreeItem = { path: string; mode: string; type: 'blob' | 'tree'; sha: string; size?: number };
export type GitHubClientOptions = { userAccess?: boolean; fetch?: typeof fetch; tokenProvider?: (installationId: string) => Promise<{ token: string }> };

async function githubFetch<T>(installationId: string, path: string, options: GitHubClientOptions = {}): Promise<T> {
    const { token } = await (options.tokenProvider ?? installationToken)(installationId);
    const response = await (options.fetch ?? fetch)(`${API}${path}`, {
        headers: { Accept: ACCEPT, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
        cache: 'no-store',
    });
    if (!response.ok) throw new Error(`GitHub API request failed (${response.status}).`);
    return (await response.json()) as T;
}

export async function listGitHubRepositories(installationId: string, options?: GitHubClientOptions): Promise<GitHubRepository[]> {
    const result: GitHubRepository[] = [];
    const path = options?.userAccess ? `/user/installations/${encodeURIComponent(installationId)}/repositories` : '/installation/repositories';
    for (let page = 1; page <= 10; page += 1) {
        const response = await githubFetch<{ repositories: Array<{ id: number; full_name: string; default_branch: string; private: boolean }> }>(
            installationId,
            `${path}?per_page=100&page=${page}`,
            options,
        );
        result.push(...response.repositories.map(repo => ({ id: String(repo.id), fullName: repo.full_name, defaultBranch: repo.default_branch, private: repo.private })));
        if (response.repositories.length < 100) break;
    }
    return result.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

async function repositoryTree(installationId: string, repositoryFullName: string, branch: string, options?: GitHubClientOptions) {
    const repoPath = repositoryFullName
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
    const tree = await githubFetch<{ sha: string; truncated: boolean; tree: GitTreeItem[] }>(
        installationId,
        `/repos/${repoPath}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
        options,
    );
    if (tree.truncated) throw new Error('This repository is too large to browse recursively. Choose a smaller repository.');
    return tree;
}

export async function listGitHubDirectories(installationId: string, repositoryFullName: string, branch: string, options?: GitHubClientOptions) {
    const tree = await repositoryTree(installationId, repositoryFullName, branch, options);
    const directories = new Set<string>(['']);
    for (const item of tree.tree) {
        if (item.type === 'tree') directories.add(item.path);
        if (item.type === 'blob' && supportedPath(item.path)) {
            const parts = item.path.split('/');
            parts.pop();
            while (parts.length) {
                directories.add(parts.join('/'));
                parts.pop();
            }
        }
    }
    return [...directories].sort((a, b) => a.localeCompare(b));
}

function selectableBlob(item: GitTreeItem) {
    return item.type === 'blob' && (item.mode === '100644' || item.mode === '100755') && supportedPath(item.path);
}

export async function gitHubCatalogue(installationId: string, repository: string, branch: string, rootPath: string, options?: GitHubClientOptions) {
    const tree = await repositoryTree(installationId, repository, branch, options);
    const prefix = rootPath ? rootPath + '/' : '';
    if (rootPath && !tree.tree.some(item => item.type === 'tree' && item.path === rootPath)) throw new Error('The selected GitHub directory is unavailable.');
    return tree.tree
        .filter(item => item.path.startsWith(prefix) && (item.type === 'tree' || selectableBlob(item)))
        .map(
            (item): SyncEntry => ({
                id: item.path.slice(prefix.length),
                name: item.path.split('/').pop()!,
                kind: item.type === 'tree' ? 'folder' : 'file',
            }),
        );
}

export function validateGitHubSelection(entries: SyncEntry[], rules: SyncRule[], previous?: SyncRule[] | null) {
    // Keep saved paths selectable even if the last commit removed the file.
    const kinds = new Map(previous?.map(rule => [rule.id, rule.kind]));
    for (const entry of entries) kinds.set(entry.id, entry.kind);
    kinds.set('', 'folder');
    if (rules.some(rule => kinds.get(rule.id) !== rule.kind)) throw new Error('A selected GitHub item is unavailable. Reopen the picker.');
    return rules.map(rule => ({ ...rule, ancestors: pathAncestors(rule.id) }));
}

function supportedPath(path: string) {
    return /\.(?:md|markdown|ya?ml|txt)$/i.test(path);
}

export async function readGitHubConnectorSnapshot(connector: KnowledgeConnector, options?: GitHubClientOptions) {
    if (connector.provider !== 'github' || !connector.installationId || !connector.repositoryFullName || !connector.defaultBranch)
        throw new Error('Invalid GitHub connector configuration.');
    const { installationId, repositoryFullName, defaultBranch } = connector;
    const tree = await repositoryTree(installationId, repositoryFullName, defaultBranch, options);
    const prefix = connector.rootPath ? `${connector.rootPath.replace(/\/+$/g, '')}/` : '';
    const selection = connector.syncSelection && selectionIndex(connector.syncSelection);
    const blobs = tree.tree.filter(item => {
        if (!selectableBlob(item) || !item.path.startsWith(prefix)) return false;
        const id = item.path.slice(prefix.length);
        return !selection || selection.included(id, pathAncestors(id), 'file');
    });
    const tooLarge = blobs.find(item => (item.size ?? 0) > KNOWLEDGE_SOURCE_MAX_BYTES);
    if (tooLarge) throw new Error(`${tooLarge.path} exceeds the 10 MB knowledge-source limit.`);
    const repoPath = repositoryFullName
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
    const files = await Promise.all(
        blobs.map(async blob => {
            const result = await githubFetch<{ content: string; encoding: string }>(installationId, `/repos/${repoPath}/git/blobs/${encodeURIComponent(blob.sha)}`, options);
            if (result.encoding !== 'base64') throw new Error(`GitHub returned an unsupported encoding for ${blob.path}.`);
            const bytes = Buffer.from(result.content.replace(/\s/g, ''), 'base64');
            if (bytes.byteLength > KNOWLEDGE_SOURCE_MAX_BYTES) throw new Error(`${blob.path} exceeds the 10 MB knowledge-source limit.`);
            const contentText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            return {
                path: blob.path,
                sha: blob.sha,
                contentText,
                sourceUrl: `https://github.com/${repoPath}/blob/${encodeURIComponent(defaultBranch)}/${blob.path.split('/').map(encodeURIComponent).join('/')}`,
            };
        }),
    );
    const folders = selection
        ? tree.tree.flatMap(item => {
              if (item.type !== 'tree' || !item.path.startsWith(prefix)) return [];
              const id = item.path.slice(prefix.length);
              if (!selection.included(id, pathAncestors(id), 'folder') && !selection.includedBranches.has(id)) return [];
              const slash = id.lastIndexOf('/');
              return [{ id, name: id.slice(slash + 1), parent: slash < 0 ? '' : id.slice(0, slash) }];
          })
        : undefined;
    return { commitSha: tree.sha, files, folders };
}
