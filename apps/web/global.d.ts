// Standalone typechecks run before Next.js generates next-env.d.ts.
/// <reference types="next/image-types/global" />

declare module '*.css';

declare module '*.wasm?url' {
  const url: string;
  export default url;
}
declare module '*.worker.js?url' {
  const url: string;
  export default url;
}

declare module 'ssh2';
declare module 'ssh2-no-cpu-features';

type AuthBridge = {
  openExternal: (url: string) => Promise<void>;
  onCallback: (callback: (url: string) => void) => () => void;
};

type UpdateBridgeState = {
  readyToInstall: boolean;
  version: string | null;
};

type McpBridgeState = {
  enabled: boolean;
  running: boolean;
  endpoint: string;
  error: string | null;
};

interface Window {
  authBridge?: AuthBridge;
  chatLinkBridge?: {
    open: (url: string, target: 'preview' | 'external') => Promise<void>;
  };
  localeBridge?: {
    getLocale: () => Promise<'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES'>;
    setLocale: (locale: 'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES') => Promise<'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES'>;
    onLocaleChanged: (callback: (locale: 'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES') => void) => () => void;
  };
  themeBridge?: {
    getTheme: () => Promise<'light' | 'dark' | 'system'>;
    setTheme: (theme: 'light' | 'dark' | 'system') => Promise<'light' | 'dark' | 'system'>;
    onThemeChanged: (callback: (theme: 'light' | 'dark' | 'system') => void) => () => void;
  };
  updateBridge?: {
    getState: () => Promise<UpdateBridgeState>;
    restartAndInstall: () => Promise<boolean>;
    onStateChanged: (callback: (state: UpdateBridgeState) => void) => () => void;
  };
  mcpBridge?: {
    getState: (userId?: string) => Promise<McpBridgeState>;
    start: (desktopGrant: string, userId: string) => Promise<McpBridgeState>;
    stop: (userId?: string) => Promise<McpBridgeState>;
    stopActive: () => Promise<McpBridgeState>;
  };
  logBridge?: {
    log: (level: 'info' | 'warn' | 'error', ...args: unknown[]) => void;
  };
  electron?: {
    platform: string;
    isPackaged: boolean;
    selectSqliteFile?: () => Promise<string | null>;
    selectDatabaseDirectory?: () => Promise<string | null>;
    connectionImport?: import('@dory/shared/types/connection-import').ConnectionImportBridge;
    selectLocalFile?: (extensions?: readonly string[]) => Promise<string | null>;
    selectLocalFiles?: (extensions: readonly string[]) => Promise<string[]>;
  };
}
