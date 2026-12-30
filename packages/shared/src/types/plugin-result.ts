// Public provenance only. Credentials, cursors and replay parameters never enter an Artifact.
export type PluginResultSource = {
    appId: string;
    driverId: string;
    method: string;
    scope: 'complete' | 'partial' | 'topK';
    replayable: boolean;
    version?: number | string;
    topK?: number;
    approximate?: boolean;
    metric?: string;
};
