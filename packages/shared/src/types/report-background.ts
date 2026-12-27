export type ReportBackgroundMode = 'enabled' | 'paused' | 'disabled';
export type ReportBackgroundAction = 'status' | 'enable' | 'pause' | 'resume' | 'disable' | 'login-on' | 'login-off';
export interface ReportBackgroundState {
    mode: ReportBackgroundMode;
    running: boolean;
    login: boolean;
    loginStatus: 'on' | 'off' | 'unavailable' | 'external' | 'blocked';
}

export type ReportBackgroundBridge = (action: ReportBackgroundAction) => Promise<ReportBackgroundState>;
