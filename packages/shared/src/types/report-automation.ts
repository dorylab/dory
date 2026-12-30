export const reportChannels = ['inbox', 'email', 'webhook', 'slack', 'feishu', 'dingtalk', 'wecom'] as const;
export const reportFormats = ['link', 'metrics', 'summary', 'image', 'pdf'] as const;
export type ReportChannel = (typeof reportChannels)[number];
export type ReportFormat = (typeof reportFormats)[number];
export type ReportCadence = { frequency: 'hourly' | 'daily' | 'weekly'; zone: string; hour: number; minute: number; weekday: number };
export type ReportBinding = { connectionId: string; identityId: string; fingerprint: string };
export type RefreshPlan = { kind: 'refresh'; revision: number; bindings: ReportBinding[]; serviceId?: string };
export type DeliveryPlan = {
    kind: 'delivery';
    shareId: string;
    grantRevision: number;
    revision: number;
    channel: ReportChannel;
    formats: ReportFormat[];
    card?: boolean;
    template: string;
    recipientUserId?: string;
    recipientEmail?: string;
    sealedUrl?: string;
    inbox?: { runId: string; sealedText: string }[];
    follow: boolean;
    groupApproved: boolean;
};
export type ReportPlan = RefreshPlan | DeliveryPlan;
export type ReportTaskState = 'active' | 'paused' | 'cancelled';
export type ReportAttemptState = 'running' | 'sending' | 'accepted' | 'failed' | 'unknown' | 'cancelled' | 'skipped';
export type ReportAttemptReason =
    | 'access'
    | 'version'
    | 'unsupported'
    | 'configuration'
    | 'source'
    | 'delivery'
    | 'expired'
    | 'cancelled'
    | 'superseded'
    | 'unchanged'
    | 'summary'
    | 'timeout'
    | 'unknown';

export const acceptsFiles = (channel: ReportChannel) => ['email', 'webhook', 'inbox'].includes(channel);
export type ScheduleView = {
    id: string;
    documentId: string;
    name: string;
    updatedAt: string;
    state: ReportTaskState;
    reason: ReportAttemptReason | null;
    cadence: ReportCadence;
    lastSuccess: string | null;
    nextAt: string;
    busy: boolean;
    serviceId: string | null;
    revision?: number;
    actor: string;
    shareId?: string;
    channel?: ReportChannel;
    formats?: ReportFormat[];
    target?: string;
    card?: boolean;
    template?: string;
    runs: {
        id: string;
        state: ReportAttemptState;
        scheduledAt: string;
        finishedAt?: string | null;
        readAt: string | null;
        reason: ReportAttemptReason | null;
        batchId: string | null;
        actorId: string;
        changedBy: string;
    }[];
};
export type AutomationView = {
    enabled: boolean;
    admin: boolean;
    jobs: ScheduleView[];
    accounts: { id: string; name: string; revision: number; documentId: string }[];
    sources: { connectionId: string; name: string; identities: { id: string; name: string }[] }[];
    latest?: { id: string; capturedAt: string };
    unavailable?: boolean;
};
export type DeliveryPreview = { text: string; files: { filename: string; contentType: string; base64: string }[]; path: string; warning?: ReportAttemptReason };
