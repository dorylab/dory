import { app, dialog, ipcMain, powerMonitor, protocol, shell, Menu, type MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_ID, DISTRIBUTION, PROTOCOL, isDev } from './main/constants.js';
import { registerConnectionImport } from './main/connection-import/index.js';
import { registerChatLinks } from './main/chat-link-browser.js';
import { ensureDirectoryExists } from './main/filesystem.js';
import { createMainI18n } from './main/i18n.js';
import { getStoredLocale, registerLocaleIpc } from './main/locale.js';
import { getMainLogFilePath, setupMainLogger } from './main/logger.js';
import { createMcpProxyManager } from './main/mcp-proxy.js';
import { registerReportBackground } from './main/report-background.js';
import { backgroundFlag, shouldStayResident } from './main/report-background-settings.js';
import { registerProtocolClient } from './main/protocol.js';
import { createStandaloneServerManager } from './main/server.js';
import { resolveDesktopDataPaths } from './main/storage-paths.js';
import { parseDoryDeepLink } from './main/deep-link.js';
import { setUpdaterLocale, setupUpdater } from './main/updater.js';
import type { UpdateChannel } from './main/updater/types.js';
import {
  createMainWindow,
  focusMainWindow,
  hasMainWindow,
  getMainWindow,
  isMainWindowQuitting,
  loadMainWindowUrl,
  sendAuthCallback,
  setPendingAuthCallback,
  setMainWindowQuitting,
} from './main/window.js';
import { applyTheme, getStoredTheme, registerThemeIpc } from './main/theme.js';
import { appRouteScope } from './main/apps/route-scope.js';
import { registerApps } from './main/apps/index.js';
import { getUserDataPath } from './paths.js';

// Custom schemes must be registered before app.ready. The resource handler is installed separately.
protocol.registerSchemesAsPrivileged([
  { scheme: 'dory-app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

const databasePath = resolveDesktopDataPaths(getUserDataPath()).database;
ensureDirectoryExists(databasePath);

const { log, logWarn, logError } = setupMainLogger({
  isDev,
  databasePath,
  protocol: PROTOCOL,
});

const serverManager = createStandaloneServerManager({
  onUnexpectedExit: recoverBackgroundRuntime,
  isDev,
  userDataPath: getUserDataPath(),
  databasePath,
  log,
  logWarn,
  logError,
});
const mcpProxyManager = createMcpProxyManager({
  log,
  logWarn,
  logError,
});
let reportBackground: ReturnType<typeof registerReportBackground> | undefined;
let shuttingDown = false;
let backgroundRecovery: NodeJS.Timeout | undefined;
let nextRecovery = 0;
let startDeferredUpdates: (() => void) | undefined;

function recoverBackgroundRuntime() {
  if (!reportResident() || backgroundRecovery) return;
  backgroundRecovery = setTimeout(() => {
    backgroundRecovery = undefined;
    if (!reportResident()) return;
    nextRecovery = Date.now() + 60_000;
    void serverManager.getAppUrl().catch(error => {
      logWarn('[reports] background runtime recovery failed', error);
      recoverBackgroundRuntime();
    });
  }, Math.max(1000, nextRecovery - Date.now()));
  backgroundRecovery.unref();
}


function quitCompletely() {
  setMainWindowQuitting(true);
  app.quit();
}

function beginShutdown() {
  shuttingDown = true;
  setMainWindowQuitting(true);
}

function openDesktop() {
  if (!app.isReady()) return;
  void app.dock?.show();
  if (!hasMainWindow()) void launch();
  else focusMainWindow();
}

function reportResident() {
  return shouldStayResident({
    ready: reportBackground?.ready() ?? false,
    quitting: isMainWindowQuitting(),
    systemShutdown: shuttingDown,
  });
}

let resetApps: (() => void) | undefined;
let attachProject: ((session: string) => void) | undefined;
const pendingProjects = new Set<string>();
let launchPromise: Promise<void> | null = null;
let launchDockBounceId: number | null = null;
let pendingWorkspacePath: string | null = null;

registerThemeIpc();
applyTheme(getStoredTheme());
log('[electron] distribution:', DISTRIBUTION);
log('[electron] userData path:', app.getPath('userData'));
log('[electron] stored theme on boot:', getStoredTheme());
log('[electron] stored locale on boot:', getStoredLocale());

function startLaunchDockBounce() {
  if (process.platform !== 'darwin' || launchDockBounceId !== null) return;
  const dock = app.dock;
  if (!dock) return;
  const bounceId = dock.bounce('informational');
  if (bounceId === -1) return;
  launchDockBounceId = bounceId;
  log('[electron] launch dock bounce started:', bounceId);
}

function stopLaunchDockBounce() {
  if (process.platform !== 'darwin' || launchDockBounceId === null) return;
  const dock = app.dock;
  if (!dock) return;
  dock.cancelBounce(launchDockBounceId);
  log('[electron] launch dock bounce stopped:', launchDockBounceId);
  launchDockBounceId = null;
}

function createUpdateChannelMenuItems(options: {
  getUpdateChannel: () => UpdateChannel;
  onSelectUpdateChannel: (channel: UpdateChannel) => void | Promise<void>;
  stableChannelLabel: string;
  betaChannelLabel: string;
}): MenuItemConstructorOptions[] {
  return [
    {
      label: options.stableChannelLabel,
      type: 'radio',
      checked: options.getUpdateChannel() === 'latest',
      click: () => {
        void options.onSelectUpdateChannel('latest');
      },
    },
    {
      label: options.betaChannelLabel,
      type: 'radio',
      checked: options.getUpdateChannel() === 'beta',
      click: () => {
        void options.onSelectUpdateChannel('beta');
      },
    },
  ];
}

function createUpdateChannelSubmenuIfVisible(options: {
  getUpdateChannel: () => UpdateChannel;
  onSelectUpdateChannel: (channel: UpdateChannel) => void | Promise<void>;
  updateChannelLabel: string;
  stableChannelLabel: string;
  betaChannelLabel: string;
}): MenuItemConstructorOptions[] {
  if (!isDev) {
    return [];
  }

  return [{
    label: options.updateChannelLabel,
    submenu: createUpdateChannelMenuItems(options),
  } satisfies MenuItemConstructorOptions];
}

function setupAppMenu(options: {
  onCheckUpdate: () => void;
  onSelectUpdateChannel: (channel: UpdateChannel) => void | Promise<void>;
  getUpdateChannel: () => UpdateChannel;
  onResetSkippedUpdate: () => void;
  onOpenUpdateDialogDebug?: () => void;
  checkForUpdatesLabel: string;
  updateChannelLabel: string;
  stableChannelLabel: string;
  betaChannelLabel: string;
  resetSkippedUpdateLabel: string;
  openUpdateDialogDebugLabel: string;
  openLogLabel: string;
  openLogFailedTitle: string;
}) {
  const logFilePath = getMainLogFilePath();
  const debugMenuItems: MenuItemConstructorOptions[] = [];
  const updateChannelMenuItems = createUpdateChannelSubmenuIfVisible(options);
  if (options.onOpenUpdateDialogDebug) {
    const onOpenUpdateDialogDebug = options.onOpenUpdateDialogDebug;
    debugMenuItems.push({
      label: options.openUpdateDialogDebugLabel,
      click: () => {
        onOpenUpdateDialogDebug();
      },
    });
  }

  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            {
              label: options.checkForUpdatesLabel,
              click: () => {
                options.onCheckUpdate();
              },
            },
            ...updateChannelMenuItems,
            {
              label: options.resetSkippedUpdateLabel,
              click: () => {
                options.onResetSkippedUpdate();
              },
            },
            ...debugMenuItems,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        } satisfies MenuItemConstructorOptions]
      : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        ...(process.platform !== 'darwin'
          ? [
              {
                label: options.checkForUpdatesLabel,
                click: () => {
                  options.onCheckUpdate();
                },
              },
              ...updateChannelMenuItems,
              {
                label: options.resetSkippedUpdateLabel,
                click: () => {
                  options.onResetSkippedUpdate();
                },
              },
              ...debugMenuItems,
            ]
          : []),
        { type: 'separator' },
        {
          label: options.openLogLabel,
          click: async () => {
            const result = await shell.openPath(logFilePath);
            if (result) {
              logWarn('[electron] open log file failed:', result);
              dialog.showErrorBox(options.openLogFailedTitle, result);
            }
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createLocalizedMenuLabels() {
  const { t } = createMainI18n();
  return {
    checkForUpdatesLabel: t('menu.checkForUpdates'),
    updateChannelLabel: t('menu.updateChannel'),
    stableChannelLabel: t('menu.updateChannelStable'),
    betaChannelLabel: t('menu.updateChannelBeta'),
    resetSkippedUpdateLabel: t('menu.resetSkippedUpdate'),
    openUpdateDialogDebugLabel: t('menu.openUpdateDialogDebug'),
    openLogLabel: t('menu.openLog'),
    openLogFailedTitle: t('error.openLogFailed'),
  };
}

async function launch(workspacePath?: string | null) {
  if (workspacePath) {
    pendingWorkspacePath = workspacePath;
  }

  if (launchPromise) {
    log('[electron] launch already in progress');
    return launchPromise;
  }

  launchPromise = (async () => {
    try {
      void app.dock?.show();
      startDeferredUpdates?.();
      startDeferredUpdates = undefined;
      startLaunchDockBounce();
      const baseUrl = await serverManager.getAppUrl();
      const targetPath = pendingWorkspacePath;
      pendingWorkspacePath = null;
      const targetUrl = targetPath ? new URL(targetPath, baseUrl).toString() : baseUrl;
      log('[electron] launch path:', new URL(targetUrl).pathname);
      if (!hasMainWindow()) {
        createMainWindow({
          preloadPath: path.join(__dirname, 'preload.cjs'),
          resident: reportResident,
          onShutdown: beginShutdown,
          log,
        });
        const contents = getMainWindow()?.webContents;
        let routeScope = '';
        contents?.on('did-navigate', (_event, url) => { routeScope = appRouteScope(url); });
        contents?.on('did-navigate-in-page', (_event, url, mainFrame) => {
          if (!mainFrame) return;
          const next = appRouteScope(url, routeScope);
          if (next !== routeScope) resetApps?.();
          routeScope = next;
        });
        contents?.once('destroyed', () => resetApps?.());
        contents?.on('render-process-gone', () => resetApps?.());
        contents?.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
          if (mainFrame && !inPlace) resetApps?.();
        });
      }
      loadMainWindowUrl(targetUrl, log, {
        onReveal: stopLaunchDockBounce,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      stopLaunchDockBounce();
      logError('[electron] launch error:', error);
      dialog.showErrorBox('Launch Failed', message);
      quitCompletely();
    } finally {
      launchPromise = null;
      if (pendingWorkspacePath) {
        void launch();
      }
    }
  })();

  return launchPromise;
}

function handleDoryDeepLink(url: string) {
  const parsed = parseDoryDeepLink(url, PROTOCOL);
  if (!parsed) {
    logWarn('[electron] ignored invalid deep link');
    return;
  }

  if (parsed.type === 'app-dev') {
    if (attachProject) {
      attachProject(parsed.session);
      openDesktop();
    } else if (pendingProjects.size < 8) pendingProjects.add(parsed.session);
    return;
  }

  if (parsed.type === 'open') {
    if (!app.isReady()) {
      pendingWorkspacePath = parsed.path;
      return;
    }
    void launch(parsed.path);
    return;
  }

  sendAuthCallback(parsed.url, logWarn);
  openDesktop();
}

const gotLock = app.requestSingleInstanceLock();
log('[electron] singleInstanceLock:', gotLock);

if (!gotLock) {
  log('[electron] another instance owns the lock, quitting');
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    log('[electron] second instance requested');
    const deepLinkArg = argv.find(arg => arg.startsWith(`${PROTOCOL}://`));
    if (deepLinkArg) {
      handleDoryDeepLink(deepLinkArg);
    } else if (!argv.includes(backgroundFlag)) {
      openDesktop();
    }
  });

  app.on('will-finish-launching', () => {
    app.on('open-url', (event, url) => {
      event.preventDefault();
      log('[electron] received protocol URL');
      handleDoryDeepLink(url);
    });
  });

  app.whenReady().then(() => {
    log('[electron] app ready');
    log('[electron] version:', app.getVersion());
    log('[electron] execPath:', process.execPath);
    log('[electron] appPath:', app.getAppPath());
    const { locale, t } = createMainI18n();
    log('[electron] locale:', locale);
    powerMonitor.on('shutdown', beginShutdown);
    reportBackground = registerReportBackground({
      window: getMainWindow,
      url: serverManager.getAppUrl,
      open: openDesktop,
      quit: quitCompletely,
      logWarn,
    });
    registerChatLinks({ window: getMainWindow, url: serverManager.getAppUrl });
    registerConnectionImport({ window: getMainWindow, url: serverManager.getAppUrl, runtimeSecret: serverManager.getRuntimeSecret });
    const apps = registerApps({
      root: path.join(resolveDesktopDataPaths(getUserDataPath()).root, 'apps'),
      window: getMainWindow,
      url: serverManager.getAppUrl,
      runtimeSecret: serverManager.getRuntimeSecret,
    });
    resetApps = apps.reset;
    serverManager.setAppAgents(apps);
    attachProject = apps.attach;
    for (const session of pendingProjects) attachProject(session);
    pendingProjects.clear();
    registerProtocolClient(PROTOCOL, log);
    const updater = setupUpdater({ log, logWarn, logError, locale, t });
    const applyAppMenu = () => setupAppMenu({
      onCheckUpdate: () => {
        void updater.checkForUpdatesFromMenu();
      },
      onSelectUpdateChannel: channel => {
        void updater.setUpdateChannelFromMenu(channel);
      },
      getUpdateChannel: () => updater.getUpdateChannel(),
      onResetSkippedUpdate: () => {
        updater.clearSkippedVersionFromMenu();
      },
      onOpenUpdateDialogDebug: isDev
        ? () => {
            updater.openUpdateDialogDebug();
          }
        : undefined,
      ...createLocalizedMenuLabels(),
    });
    applyAppMenu();
    registerLocaleIpc(nextLocale => {
      log('[electron] locale changed:', nextLocale);
      setUpdaterLocale(nextLocale);
      reportBackground?.refresh();
      applyAppMenu();
    });

    const deepLinkArg = process.argv.find(arg => arg.startsWith(`${PROTOCOL}://`));
    let startupWorkspacePath: string | null = null;
    if (deepLinkArg) {
      log('[electron] pending deep link on ready');
      const parsed = parseDoryDeepLink(deepLinkArg, PROTOCOL);
      if (parsed?.type === 'open') {
        startupWorkspacePath = parsed.path;
      } else if (parsed?.type === 'app-dev') {
        attachProject(parsed.session);
      } else if (parsed?.type === 'auth') {
        setPendingAuthCallback(parsed.url);
      } else {
        logWarn('[electron] ignored invalid startup deep link');
      }
    }

    if (!deepLinkArg && !pendingWorkspacePath && !hasMainWindow() && !launchPromise) {
      if (reportBackground.mode === 'exit') {
        quitCompletely();
        return;
      }
      if (reportBackground.mode === 'background') {
        startDeferredUpdates = updater.startAutoUpdateChecks;
        app.dock?.hide();
        // instrumentation.ts runs the scheduler as soon as the shared Next runtime starts.
        void serverManager.getAppUrl().catch(error => {
          logError('[reports] failed to start local runtime', error);
          quitCompletely();
        });
        return;
      }
    }
    void launch(startupWorkspacePath);
    updater.startAutoUpdateChecks();
  });

  app.on('activate', () => {
    log('[electron] app activate');
    openDesktop();
  });

  app.on('window-all-closed', () => {
    log('[electron] window-all-closed');
    if (process.platform !== 'darwin' && !reportResident()) app.quit();
  });
}

app.on('before-quit', event => {
  if (reportResident()) {
    event.preventDefault();
    log('[reports] continuing in the tray');
    getMainWindow()?.hide();
    app.dock?.hide();
    void mcpProxyManager.stop({ persist: false });
    return;
  }
  clearTimeout(backgroundRecovery);
  reportBackground?.dispose();
  log('[electron] before-quit');
  setMainWindowQuitting(true);
  void mcpProxyManager.stop({ persist: false });
  serverManager.stopStandaloneServer();
});

ipcMain.handle('auth:openExternal', async (_event, url: string) => {
  if (typeof url !== 'string' || url.length === 0) {
    throw new Error('Invalid URL');
  }
  await shell.openExternal(url);
});

ipcMain.handle('filesystem:select-sqlite-file', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      {
        name: 'Database File',
        extensions: ['sqlite', 'db', 'sqlite3', 'duckdb'],
      },
      {
        name: 'All Files',
        extensions: ['*'],
      },
    ],
  });

  if (result.canceled) {
    return null;
  }

  return result.filePaths[0] ?? null;
});

ipcMain.handle('filesystem:select-database-directory', async () => {
  const result = await dialog.showOpenDialog({
    defaultPath: path.join(app.getPath('home'), 'Dory', 'databases'),
    properties: ['openDirectory', 'createDirectory'],
  });

  if (result.canceled) {
    return null;
  }

  return result.filePaths[0] ?? null;
});

ipcMain.handle('filesystem:select-local-file', async (_event, requested?: unknown, multiple = false) => {
  const supported = ['csv', 'tsv', 'parquet', 'json', 'jsonl', 'ndjson', 'xlsx', 'xlsm'];
  const extensions = Array.isArray(requested) ? supported.filter(ext => requested.includes(ext)) : [];
  const result = await dialog.showOpenDialog({
    properties: multiple === true ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: extensions.length
      ? [{ name: 'Data Files', extensions }]
      : [{ name: 'Data Files', extensions: supported }, { name: 'All Files', extensions: ['*'] }],
  });

  if (multiple === true) return result.canceled ? [] : result.filePaths;
  if (result.canceled) {
    return null;
  }

  return result.filePaths[0] ?? null;
});

ipcMain.handle('mcp:get-state', async (_event, userId?: string) => {
  return mcpProxyManager.getState(userId);
});

ipcMain.handle('mcp:start', async (_event, desktopGrant: string, userId: string) => {
  if (typeof desktopGrant !== 'string' || !desktopGrant.trim()) {
    throw new Error('MCP desktop grant is required.');
  }
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('MCP user id is required.');
  }
  const targetUrl = await serverManager.getAppUrl();
  return mcpProxyManager.start(targetUrl, desktopGrant, userId);
});

ipcMain.handle('mcp:stop', async (_event, userId?: string) => {
  return mcpProxyManager.stop({ userId });
});

ipcMain.handle('mcp:stop-active', async () => {
  return mcpProxyManager.stopActive();
});

ipcMain.on('log:renderer', (_event, level: string, ...args: unknown[]) => {
  const safeArgs = args.map(arg => {
    if (typeof arg === 'string') return arg;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  });
  if (level === 'warn') {
    logWarn('[renderer]', ...safeArgs);
    return;
  }
  if (level === 'error') {
    logError('[renderer]', ...safeArgs);
    return;
  }
  log('[renderer]', ...safeArgs);
});
