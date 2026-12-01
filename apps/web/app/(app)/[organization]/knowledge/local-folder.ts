import { selectionIndex, pathAncestors, type SyncEntry, type SyncRule } from '@dory/shared/utils/knowledge-sync-selection';

type DirectoryHandle = FileSystemDirectoryHandle & {
    queryPermission(options: { mode: 'read' }): Promise<PermissionState>;
};
export type FolderSelection = { name: string; directories?: string[]; files: { path: string; contentText: string }[]; handle?: DirectoryHandle };
const picker = () => (window as Window & { showDirectoryPicker?: (options: { mode: 'read' }) => Promise<DirectoryHandle> }).showDirectoryPicker;
export const hasDirectoryPicker = () => Boolean(picker());

async function storeHandle<T>(access: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('dory-knowledge-directories', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('handles');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    try {
        return await new Promise<T>((resolve, reject) => {
            const tx = db.transaction('handles', access);
            const request = operation(tx.objectStore('handles'));
            tx.oncomplete = () => resolve(request.result);
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

export function saveDirectoryHandle(id: string, handle?: DirectoryHandle) {
    return handle ? storeHandle('readwrite', store => store.put(handle, id)) : storeHandle('readwrite', store => store.delete(id));
}

export async function rememberedDirectory(id: string) {
    const handle = await storeHandle<DirectoryHandle | undefined>('readonly', store => store.get(id)).catch(() => undefined);
    return handle && (await handle.queryPermission({ mode: 'read' })) === 'granted' ? handle : undefined;
}

export type LocalTree = {
    name: string;
    handle?: DirectoryHandle;
    list: (parent: string) => Promise<SyncEntry[]>;
    file: (path: string) => Promise<File>;
};

export async function readDirectory(handle?: DirectoryHandle): Promise<LocalTree> {
    const root = handle ?? (await picker()!.call(window, { mode: 'read' }));
    async function directory(path: string) {
        let current: FileSystemDirectoryHandle = root;
        for (const part of path ? path.split('/') : []) current = await current.getDirectoryHandle(part);
        return current;
    }
    return {
        name: root.name,
        handle: root,
        async list(parent) {
            const entries: SyncEntry[] = [];
            for await (const child of (await directory(parent)).values()) {
                if (child.kind === 'file' && !/\.(md|markdown)$/i.test(child.name)) continue;
                entries.push({ id: parent ? parent + '/' + child.name : child.name, name: child.name, kind: child.kind === 'directory' ? 'folder' : 'file' });
            }
            return entries;
        },
        async file(path) {
            const split = path.lastIndexOf('/');
            const parent = await directory(split < 0 ? '' : path.slice(0, split));
            return (await parent.getFileHandle(path.slice(split + 1))).getFile();
        },
    };
}

type TranslateFolderError = (key: 'Errors.ReadableDirectory' | 'Errors.SingleDirectory' | 'Errors.DirectoryLimit' | 'Errors.LocalSyncLimit') => string;

export async function readDirectoryInput(list: File[], t: TranslateFolderError): Promise<LocalTree> {
    const name = list[0]?.webkitRelativePath.split('/')[0];
    if (!name) throw new Error(t('Errors.ReadableDirectory'));
    const children = new Map<string, SyncEntry[]>();
    const directories = new Set<string>();
    const files = new Map<string, File>();
    for (const file of list) {
        if (!file.webkitRelativePath.startsWith(name + '/')) throw new Error(t('Errors.SingleDirectory'));
        let parent = '';
        const parts = file.webkitRelativePath.slice(name.length + 1).split('/');
        for (const [i, part] of parts.entries()) {
            const id = parent ? parent + '/' + part : part;
            const folder = i < parts.length - 1;
            if (folder ? !directories.has(id) : /\.(md|markdown)$/i.test(part)) {
                if (folder) directories.add(id);
                else files.set(id, file);
                const siblings = children.get(parent) ?? [];
                siblings.push({ id, name: part, kind: folder ? 'folder' : 'file' });
                children.set(parent, siblings);
            }
            parent = id;
        }
    }
    return { name, list: async parent => children.get(parent) ?? [], file: async path => files.get(path)! };
}

export async function readLocalSnapshot(tree: LocalTree, rules: SyncRule[], t: TranslateFolderError): Promise<FolderSelection> {
    const index = selectionIndex(rules);
    const directories: string[] = [];
    const files: FolderSelection['files'] = [];
    const pending = [''];
    let bytes = 0;
    for (const parent of pending) {
        for (const entry of await tree.list(parent)) {
            const included = index.included(entry.id, pathAncestors(entry.id), entry.kind);
            if (entry.kind === 'folder' && (included || index.includedBranches.has(entry.id))) {
                if (directories.length >= 10000) throw new Error(t('Errors.DirectoryLimit'));
                directories.push(entry.id);
                pending.push(entry.id);
            } else if (entry.kind === 'file' && included) {
                const file = await tree.file(entry.id);
                bytes += file.size;
                if (bytes > 50_000_000 || file.size > 10_000_000 || files.length >= 5000) throw new Error(t('Errors.LocalSyncLimit'));
                files.push({ path: entry.id, contentText: await file.text() });
            }
        }
    }
    return { name: tree.name, handle: tree.handle, directories, files };
}
