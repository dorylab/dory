import type { ConnectionTlsMode, ConnectionType } from './connections.js';

export type ImportSource = 'tableplus' | 'sequelace' | 'dbeaver' | 'datagrip' | 'beekeeper' | 'navicat';
export type ImportSourceState = 'ready' | 'empty' | 'missing' | 'file' | 'denied' | 'invalid' | 'partial';
export interface SourceSummary {
    source: ImportSource;
    state: ImportSourceState;
    count: number;
}
export type ImportFileField = 'privateKey' | 'caCertificatePath' | 'clientCertificatePath' | 'clientPrivateKeyPath' | 'path';
export type ImportIssue =
    | 'unsupported'
    | 'security'
    | 'invalid'
    | 'required'
    | 'files'
    | 'changed'
    | 'duplicate'
    | 'conflict'
    | 'missingPassword'
    | 'failed'
    | 'uncertain'
    | 'skipped'
    | 'cancelled';

export interface CandidatePreview {
    id: string;
    source: ImportSource;
    name: string;
    type: ConnectionType | null;
    driver: string;
    host: string;
    port: number;
    database: string;
    username: string;
    /** Describes the source configuration, never a claim that a saved password was recovered. */
    dbeaverAuth?: 'saveEnabled' | 'preconfigured' | 'selectedFile';
    path?: string;
    ssh?: { host: string; port: number; username: string; authMethod: 'private_key' | 'password'; privateKeyPath?: string };
    tls: {
        mode: ConnectionTlsMode;
        caCertificatePath?: string;
        clientCertificatePath?: string;
        clientPrivateKeyPath?: string;
        serverName?: string;
        ciphers?: string;
        minVersion?: string;
        maxVersion?: string;
    };
    options: Record<string, string | number | boolean>;
    issue?: ImportIssue;
    requiredFiles: ImportFileField[];
}
export interface ImportEdits {
    name?: string;
    username?: string;
    host?: string;
    port?: number;
    database?: string;
    sshUsername?: string;
    sshHost?: string;
    sshPort?: number;
}
export interface ImportDecision {
    id: string;
    edits: ImportEdits;
    separate: boolean;
    /** Only supplied at commit, never part of a preview or query cache. */
    credentials?: { password?: string; sshPassword?: string; passphrase?: string; tlsPassphrase?: string };
}
export interface ImportResult {
    id: string;
    status: 'created' | 'skipped' | 'failed';
    issue?: ImportIssue;
    connectionId?: string;
}
export interface ImportSession {
    id: string;
    organization: string;
    sources: SourceSummary[];
}
export interface ConnectionImportBridge {
    discover(): Promise<ImportSession>;
    openProject(): Promise<ImportSession | null>;
    chooseLocation(session: string, source: ImportSource, file?: boolean): Promise<SourceSummary | null>;
    preview(session: string, sources: ImportSource[]): Promise<CandidatePreview[]>;
    chooseFile(session: string, id: string, field: ImportFileField): Promise<CandidatePreview | null>;
    commit(session: string, decisions: ImportDecision[], includePasswords: boolean): Promise<ImportResult[]>;
    cancel(session: string): Promise<void>;
}
