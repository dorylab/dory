import { app, BrowserWindow, dialog, ipcMain, shell, type MessageBoxOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronUpdater from 'electron-updater';
import { isBetaDistribution, isDev } from './constants.js';
import type { MainTranslator } from './i18n.js';
import type { MainLocale } from './locale.js';
import type { LogFn } from './logger.js';
import {
    createCheckInProgressState,
    createDebugDownloadingState,
    createDownloadPendingState,
    createDownloadingState,
    createUpdateAvailableState,
} from './updater/dialog-state.js';
import { updaterPreferenceStore } from './updater/preferences.js';
import { RestartInstallCoordinator } from './updater/restart-install-coordinator.js';
import type {
    AvailableDialogState,
    ProgressDialogState,
    RendererUpdaterState,
    SetupUpdaterOptions,
    UpdateChannel,
    UpdateAction,
    UpdateInfo,
    ProgressInfo,
} from './updater/types.js';
import {
    canInstallUpdateInCurrentLocation,
    compareVersions,
    getAppBundlePath,
    getCenteredPosition,
    getDialogBackgroundColor,
    getDialogHtmlPath,
    showDialog,
    showDialogAndFocus,
} from './updater/utils.js';
import { getMainWindow, setMainWindowQuitting } from './window.js';
import { getDefaultUpdateChannelForVersion } from './updater/preferences.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { autoUpdater } = electronUpdater;

let availableDialog: BrowserWindow | null = null;
let progressDialog: BrowserWindow | null = null;
let queuedAvailableState: AvailableDialogState | null = null;
let queuedProgressState: ProgressDialogState | null = null;
let isManualCheck = false;
let checkInProgress = false;
let downloadInProgress = false;
let downloadCanceledByUser = false;
let shouldAutoInstallAfterDownload = false;
let showDownloadProgressDialog = false;
let availableVersion: string | null = null;
let manualDownloadUrl: string | null = null;
let currentLocale = 'en-US';
let debugPreviewMode = false;
let debugProgressTimer: NodeJS.Timeout | null = null;
const restartInstallCoordinator = new RestartInstallCoordinator();
let showCheckingDialog = false;
let latestDownloadProgressState: ProgressDialogState | null = null;
let hasFocusedProgressDialogForCurrentDownload = false;
let progressDialogDismissedForCurrentDownload = false;
let isClosingProgressDialogProgrammatically = false;
let rendererUpdaterState: RendererUpdaterState = {
    readyToInstall: false,
    version: null,
};
let activeUpdateChannel: UpdateChannel = 'latest';
let lastCheckTime = 0;
let autoUpdateStartupTimer: NodeJS.Timeout | null = null;
let autoUpdateIntervalTimer: NodeJS.Timeout | null = null;
let autoUpdateChecksStarted = false;
let autoUpdateStartupCheckPending = false;

const INITIAL_AUTO_UPDATE_DELAY_MS = 15 * 1000;
const STABLE_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BETA_UPDATE_INTERVAL_MS = STABLE_UPDATE_INTERVAL_MS;
const FOCUS_CHECK_THRESHOLD_MS = 60 * 60 * 1000;

function manualLinuxPackage(): 'deb' | 'AppImage' | null {
    if (process.platform !== 'linux' || !app.isPackaged) return null;
    if (autoUpdater instanceof electronUpdater.DebUpdater) return 'deb';
    const image = process.env.APPIMAGE;
    if (!image) return null;
    try {
        // AppImageUpdater replaces the file in its parent directory.
        fs.accessSync(image, fs.constants.W_OK);
        fs.accessSync(path.dirname(image), fs.constants.W_OK | fs.constants.X_OK);
        return null;
    } catch {
        return 'AppImage';
    }
}

function getManualDownloadUrl(info: UpdateInfo, format: 'deb' | 'AppImage') {
    const tag = encodeURIComponent(`v${info.version}`);
    const file = `Dory-${info.version}-linux-${process.arch}.${format}`;
    const releases = 'https://github.com/dorylab/dory/releases';
    return info.files.some(entry => entry.url === file)
        ? `${releases}/download/${tag}/${encodeURIComponent(file)}`
        : `${releases}/tag/${tag}`;
}

function getChannelLabel(channel: UpdateChannel, t: MainTranslator) {
    return channel === 'beta' ? t('menu.updateChannelBeta') : t('menu.updateChannelStable');
}

function getStoredOrDefaultUpdateChannel() {
    const storedChannel = updaterPreferenceStore.get('updateChannel');
    if (storedChannel === 'beta' || storedChannel === 'latest') {
        return storedChannel;
    }

    const derivedChannel = process.platform === 'linux' && isBetaDistribution ? 'beta' : getDefaultUpdateChannelForVersion(app.getVersion());
    updaterPreferenceStore.set('updateChannel', derivedChannel);
    return derivedChannel;
}

function applyUpdateChannel(log: LogFn, channel: UpdateChannel) {
    activeUpdateChannel = channel;
    autoUpdater.channel = channel;
    autoUpdater.allowPrerelease = channel === 'beta';
    autoUpdater.allowDowngrade = false;
    updaterPreferenceStore.set('updateChannel', channel);
    log('[updater] update channel set:', channel);
}

function getAutoUpdateIntervalMs(channel: UpdateChannel) {
    if (channel === 'beta') {
        return BETA_UPDATE_INTERVAL_MS;
    }

    return STABLE_UPDATE_INTERVAL_MS;
}

interface UpdaterController {
    checkForUpdatesFromMenu: () => Promise<void>;
    getUpdateChannel: () => UpdateChannel;
    setUpdateChannelFromMenu: (channel: UpdateChannel) => Promise<void>;
    clearSkippedVersionFromMenu: () => void;
    openUpdateDialogDebug: () => void;
    startAutoUpdateChecks: () => void;
}


function closeAvailableDialog() {
    if (!availableDialog || availableDialog.isDestroyed()) {
        availableDialog = null;
        return;
    }
    availableDialog.close();
}

function closeProgressDialog() {
    if (!progressDialog || progressDialog.isDestroyed()) {
        progressDialog = null;
        return;
    }
    isClosingProgressDialogProgrammatically = true;
    progressDialog.close();
}

function closeAllDialogs() {
    closeAvailableDialog();
    closeProgressDialog();
}

function updateRendererUpdaterState(state: RendererUpdaterState) {
    rendererUpdaterState = state;
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('updater:state', state);
}

function stopDebugProgressTimer() {
    if (!debugProgressTimer) return;
    clearInterval(debugProgressTimer);
    debugProgressTimer = null;
}

function cancelActiveDownload(log: LogFn) {
    try {
        const updaterWithCancel = autoUpdater as typeof autoUpdater & {
            cancelDownload?: () => void;
        };
        updaterWithCancel.cancelDownload?.();
    } catch (error) {
        log('[updater] cancelDownload failed:', error);
    }
}

function resetDownloadProgressTracking() {
    latestDownloadProgressState = null;
    hasFocusedProgressDialogForCurrentDownload = false;
    progressDialogDismissedForCurrentDownload = false;
}

function openAvailableDialog(title: string) {
    if (availableDialog && !availableDialog.isDestroyed()) {
        availableDialog.setTitle(title);
        availableDialog.setMovable(true);
        showDialogAndFocus(availableDialog);
        return;
    }

    const pos = getCenteredPosition(534, 180);
    const parentWindow = getMainWindow();
    availableDialog = new BrowserWindow({
        width: 534,
        height: 180,
        minWidth: 534,
        minHeight: 180,
        resizable: false,
        maximizable: false,
        minimizable: false,
        fullscreenable: false,
        movable: true,
        show: false,
        title,
        ...pos,
        parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
        modal: false,
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        backgroundColor: getDialogBackgroundColor(),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        },
    });

    availableDialog.removeMenu();
    availableDialog.loadFile(getDialogHtmlPath(isDev, __dirname, 'update-available-dialog.html'));

    availableDialog.once('ready-to-show', () => {
        if (!availableDialog || availableDialog.isDestroyed()) return;
        availableDialog.setMovable(true);
        showDialogAndFocus(availableDialog);
        if (isDev) {
            availableDialog.webContents.openDevTools({ mode: 'detach', activate: false });
        }
        if (queuedAvailableState) {
            availableDialog.webContents.send('updater:available-state', queuedAvailableState);
        }
    });

    availableDialog.on('closed', () => {
        availableDialog = null;
    });
}

function openProgressDialog(title: string, focusOnShow: boolean) {
    if (progressDialog && !progressDialog.isDestroyed()) {
        progressDialog.setTitle(title);
        progressDialog.setMovable(true);
        showDialog(progressDialog, { focus: focusOnShow });
        return;
    }

    if (progressDialogDismissedForCurrentDownload && !focusOnShow) {
        return;
    }

    const pos = getCenteredPosition(400, 150);
    const parentWindow = getMainWindow();
    progressDialog = new BrowserWindow({
        width: 400,
        height: 150,
        minWidth: 400,
        minHeight: 150,
        resizable: false,
        maximizable: false,
        minimizable: false,
        fullscreenable: false,
        movable: true,
        show: false,
        title,
        ...pos,
        parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
        modal: false,
        titleBarStyle: 'default',
        backgroundColor: getDialogBackgroundColor(),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        },
    });

    progressDialog.removeMenu();
    progressDialog.loadFile(getDialogHtmlPath(isDev, __dirname, 'update-progress-dialog.html'));

    progressDialog.once('ready-to-show', () => {
        if (!progressDialog || progressDialog.isDestroyed()) return;
        progressDialog.setMovable(true);
        showDialog(progressDialog, { focus: focusOnShow });
        if (isDev) {
            progressDialog.webContents.openDevTools({ mode: 'detach', activate: false });
        }
        if (queuedProgressState) {
            progressDialog.webContents.send('updater:progress-state', queuedProgressState);
        }
    });

    progressDialog.on('closed', () => {
        if (downloadInProgress && showDownloadProgressDialog && !isClosingProgressDialogProgrammatically) {
            progressDialogDismissedForCurrentDownload = true;
        }
        isClosingProgressDialogProgrammatically = false;
        progressDialog = null;
    });
}

function showAvailableDialog(state: AvailableDialogState) {
    queuedAvailableState = state;
    openAvailableDialog(state.title);
    if (availableDialog && !availableDialog.isDestroyed()) {
        availableDialog.webContents.send('updater:available-state', state);
    }
    closeProgressDialog();
}

function showProgressDialog(state: ProgressDialogState, options: { focusOnShow?: boolean } = {}) {
    const { focusOnShow = false } = options;
    queuedProgressState = state;
    openProgressDialog(state.title, focusOnShow);
    if (progressDialog && !progressDialog.isDestroyed()) {
        progressDialog.webContents.send('updater:progress-state', state);
    }
    closeAvailableDialog();
}

function showCheckInProgress(locale: string, t: MainTranslator) {
    showProgressDialog(createCheckInProgressState(locale, t), { focusOnShow: true });
}

function showUpdateAvailable(locale: string, t: MainTranslator, info: UpdateInfo) {
    const state = createUpdateAvailableState(
        locale,
        t,
        info,
        app.getVersion(),
        updaterPreferenceStore.get('autoDownloadInstall'),
    );
    const format = manualLinuxPackage();
    manualDownloadUrl = format ? getManualDownloadUrl(info, format) : null;
    if (format) {
        state.detail = t('updater.manualPrompt', { format, arch: process.arch });
        state.primaryLabel = t('updater.downloadPackage');
        state.autoDownloadLabel = '';
    }
    showAvailableDialog(state);
}

function showDownloading(locale: string, t: MainTranslator, progress: ProgressInfo) {
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setProgressBar(Math.max(0, Math.min(1, progress.percent / 100)));
    }

    const state = createDownloadingState(locale, t, progress);
    latestDownloadProgressState = state;
    showProgressDialog(state, {
        focusOnShow: showDownloadProgressDialog && !hasFocusedProgressDialogForCurrentDownload,
    });
    if (showDownloadProgressDialog) {
        hasFocusedProgressDialogForCurrentDownload = true;
    }
}

function showDownloadPending(locale: string, t: MainTranslator) {
    const state = createDownloadPendingState(locale, t);
    latestDownloadProgressState = state;
    showProgressDialog(state, {
        focusOnShow: showDownloadProgressDialog && !hasFocusedProgressDialogForCurrentDownload,
    });
    if (showDownloadProgressDialog) {
        hasFocusedProgressDialogForCurrentDownload = true;
    }
}

function markUpdateReadyToInstall(log: LogFn, info: UpdateInfo) {
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setProgressBar(-1);
    }

    closeAllDialogs();
    updateRendererUpdaterState({
        readyToInstall: true,
        version: info.version,
    });
    log('[updater] renderer notified update ready:', info.version);
}

function showDebugDownloading(t: MainTranslator, percent: number) {
    const totalBytes = 157.7 * 1024 * 1024;
    const state = createDebugDownloadingState(currentLocale, t, percent, totalBytes);
    latestDownloadProgressState = state;
    showProgressDialog(state, {
        focusOnShow: showDownloadProgressDialog && !hasFocusedProgressDialogForCurrentDownload,
    });
    if (showDownloadProgressDialog) {
        hasFocusedProgressDialogForCurrentDownload = true;
    }
}

function startDebugDownloadFlow(log: LogFn, t: MainTranslator) {
    stopDebugProgressTimer();
    downloadInProgress = true;
    resetDownloadProgressTracking();
    let percent = 0;
    showDebugDownloading(t, percent);

    debugProgressTimer = setInterval(() => {
        percent = Math.min(100, percent + 6);
        showDebugDownloading(t, percent);
        if (percent >= 100) {
            stopDebugProgressTimer();
            log('[updater] debug download completed');
            downloadInProgress = false;
            resetDownloadProgressTracking();
            markUpdateReadyToInstall(log, { version: '1.2026.048' } as UpdateInfo);
        }
    }, 160);
}

function showNoUpdateDialog(t: MainTranslator) {
    const options: MessageBoxOptions = {
        type: 'info',
        title: t('updater.title'),
        message: t('updater.latestVersion'),
        buttons: [t('updater.ok')],
        defaultId: 0,
    };

    const parentWindow = getMainWindow();
    if (parentWindow) {
        dialog.showMessageBox(parentWindow, options);
        return;
    }

    dialog.showMessageBox(options);
}

function showUpdateError(logError: LogFn, t: MainTranslator, error: unknown, manual: boolean) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const compactRaw = rawMessage.replace(/\s+/g, ' ').trim();
    logError('[updater] update flow failed:', compactRaw || rawMessage || error);

    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setProgressBar(-1);
    }
    closeAllDialogs();

    if (manual) {
        let detail: string;
        const lower = compactRaw.toLowerCase();
        if (lower.includes('net::') || lower.includes('enotfound') || lower.includes('etimedout') || lower.includes('econnrefused') || lower.includes('network')) {
            detail = t('updater.checkFailedNetwork');
        } else if (lower.includes('404') || lower.includes('502') || lower.includes('503') || lower.includes('server')) {
            detail = t('updater.checkFailedServer');
        } else {
            detail = t('updater.checkFailedGeneric');
        }
        const options: MessageBoxOptions = {
            type: 'warning',
            title: t('updater.failed'),
            message: detail,
            buttons: [t('updater.ok')],
            defaultId: 0,
        };
        const parentWindow = getMainWindow();
        if (parentWindow && !parentWindow.isDestroyed()) {
            void dialog.showMessageBox(parentWindow, options);
        } else {
            void dialog.showMessageBox(options);
        }
    }
}

function showInstallLocationBlockedDialog(t: MainTranslator) {
    const options: MessageBoxOptions = {
        type: 'warning',
        title: t('updater.installLocationBlocked'),
        message: t('updater.installLocationBlockedDetail'),
        buttons: [t('updater.ok')],
        defaultId: 0,
    };
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
        void dialog.showMessageBox(mainWindow, options);
        return;
    }
    void dialog.showMessageBox(options);
}

function handleUpdateAction(log: LogFn, t: MainTranslator, action: UpdateAction) {
    if (restartInstallCoordinator.isInFlight()) {
        log('[updater] ignored update action while restart install is in flight:', action);
        closeAllDialogs();
        return;
    }

    switch (action) {
        case 'dismiss': {
            stopDebugProgressTimer();
            closeAllDialogs();
            // "Restart later": keep downloaded update queued for install on app quit.
            break;
        }
        case 'install-update': {
            if (!debugPreviewMode && (manualDownloadUrl || manualLinuxPackage())) {
                closeAllDialogs();
                if (manualDownloadUrl) {
                    void shell.openExternal(manualDownloadUrl).catch(error => showUpdateError(log, t, error, true));
                }
                break;
            }
            if (rendererUpdaterState.readyToInstall) {
                log('[updater] install requested and update already downloaded, restarting to install');
                handleUpdateAction(log, t, 'restart-now');
                break;
            }
            log('[updater] download requested by user');
            downloadCanceledByUser = false;
            shouldAutoInstallAfterDownload = true;
            showDownloadProgressDialog = true;
            hasFocusedProgressDialogForCurrentDownload = false;
            progressDialogDismissedForCurrentDownload = false;
            showDownloadPending(currentLocale, t);
            closeAvailableDialog();
            if (debugPreviewMode) {
                startDebugDownloadFlow(log, t);
                break;
            }
            downloadInProgress = true;
            autoUpdater.downloadUpdate().catch((error: unknown) => {
                downloadInProgress = false;
                resetDownloadProgressTracking();
                showUpdateError(log, t, error, true);
            });
            break;
        }
        case 'cancel-download': {
            log('[updater] user clicked cancel download');
            downloadCanceledByUser = true;
            shouldAutoInstallAfterDownload = false;
            showDownloadProgressDialog = false;
            if (debugPreviewMode) {
                stopDebugProgressTimer();
            } else {
                cancelActiveDownload(log);
            }

            const mainWindow = getMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.setProgressBar(-1);
            }
            downloadInProgress = false;
            resetDownloadProgressTracking();
            closeAllDialogs();
            break;
        }
        case 'restart-now': {
            if (manualLinuxPackage()) return;
            if (debugPreviewMode) {
                closeAllDialogs();
                break;
            }
            if (!canInstallUpdateInCurrentLocation()) {
                log('[updater] blocked restart install due to app location:', getAppBundlePath());
                showInstallLocationBlockedDialog(t);
                break;
            }
            if (!restartInstallCoordinator.tryStart()) {
                log('[updater] ignored duplicate restart install request');
                closeAllDialogs();
                break;
            }
            log('[updater] quitAndInstall');
            log('[updater] restart install path:', getAppBundlePath());
            log('[updater] restart install current version:', app.getVersion());
            updateRendererUpdaterState({
                readyToInstall: false,
                version: null,
            });
            closeAllDialogs();
            setMainWindowQuitting(true);
            try {
                log('[updater] invoking quitAndInstall with isSilent=false, isForceRunAfter=true');
                autoUpdater.quitAndInstall(false, true);
            } catch (error) {
                restartInstallCoordinator.resetAfterFailure();
                setMainWindowQuitting(false);
                log('[updater] quitAndInstall failed:', error);
                showUpdateError(log, t, error, true);
            }
            break;
        }
        case 'skip-version': {
            if (availableVersion) {
                updaterPreferenceStore.set('skippedVersion', availableVersion);
            }
            closeAvailableDialog();
            break;
        }
        case 'remind-later': {
            const remindLaterMs = 24 * 60 * 60 * 1000;
            updaterPreferenceStore.set('remindLaterUntil', Date.now() + remindLaterMs);
            closeAvailableDialog();
            break;
        }
    }
}

export function setupUpdater({ log, logWarn, logError, locale, t }: SetupUpdaterOptions): UpdaterController {
    currentLocale = locale;
    const updateConfigPath = path.join(process.resourcesPath, 'app-update.yml');
    const hasUpdateConfig = fs.existsSync(updateConfigPath);
    const devUpdateConfigPath = (() => {
        if (!isDev) return null;
        const candidates = [
            path.resolve(process.cwd(), 'dev-app-update.yml'),
            path.join(app.getAppPath(), 'dev-app-update.yml'),
            path.resolve(__dirname, '..', 'dev-app-update.yml'),
        ];
        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) return candidate;
        }
        return null;
    })();
    const hasDevUpdateConfig = Boolean(devUpdateConfigPath);
    if (hasDevUpdateConfig && devUpdateConfigPath) {
        autoUpdater.forceDevUpdateConfig = true;
        autoUpdater.updateConfigPath = devUpdateConfigPath;
        log('[updater] dev update config enabled:', devUpdateConfigPath);
    }
    const devFeedUrl = isDev ? (process.env.ELECTRON_UPDATER_URL || '').trim() : '';
    if (devFeedUrl && !hasDevUpdateConfig) {
        try {
            autoUpdater.setFeedURL({ provider: 'generic', url: devFeedUrl });
            log('[updater] dev feed URL set:', devFeedUrl);
        } catch (error) {
            logWarn('[updater] failed to set dev feed URL:', error);
        }
    }
    if (!hasUpdateConfig && !hasDevUpdateConfig && !devFeedUrl) {
        logWarn('[updater] app-update.yml not found, updater disabled:', updateConfigPath);
    }

    const showNotConfiguredDialog = () => {
        const options: MessageBoxOptions = {
            type: 'warning',
            title: t('updater.notConfigured'),
            message: t('updater.notConfiguredDetail'),
            buttons: [t('updater.ok')],
            defaultId: 0,
        };
        const parentWindow = getMainWindow();
        if (parentWindow) {
            dialog.showMessageBox(parentWindow, options);
            return;
        }
        dialog.showMessageBox(options);
    };

    const clearSkippedVersion = () => {
        updaterPreferenceStore.set('skippedVersion', null);
        availableVersion = null;

        const options: MessageBoxOptions = {
            type: 'info',
            title: t('updater.title'),
            message: t('updater.skipCleared'),
            buttons: [t('updater.ok')],
            defaultId: 0,
        };
        const parentWindow = getMainWindow();
        if (parentWindow) {
            dialog.showMessageBox(parentWindow, options);
            return;
        }
        dialog.showMessageBox(options);
    };

    const openUpdateDialogDebug = () => {
        debugPreviewMode = true;
        showAvailableDialog({
            lang: locale,
            title: t('updater.title'),
            message: t('updater.updateAvailable', { version: '1.2026.048' }),
            detail: t('updater.updatePrompt', { currentVersion: app.getVersion() }),
            autoDownloadLabel: t('updater.autoDownloadInstall'),
            autoDownloadChecked: updaterPreferenceStore.get('autoDownloadInstall'),
            tertiaryLabel: t('updater.skipVersion'),
            secondaryLabel: t('updater.remindLater'),
            primaryLabel: t('updater.installUpdate'),
        });
    };

    ipcMain.on('updater:action', (_event, action: UpdateAction) => {
        handleUpdateAction(log, t, action);
    });

    ipcMain.on('updater:auto-download', (_event, enabled: boolean) => {
        updaterPreferenceStore.set('autoDownloadInstall', Boolean(enabled));
    });

    ipcMain.removeHandler('updater:get-state');
    ipcMain.handle('updater:get-state', async () => rendererUpdaterState);

    ipcMain.removeHandler('updater:restart-and-install');
    ipcMain.handle('updater:restart-and-install', async () => {
        if (restartInstallCoordinator.isInFlight()) {
            log('[updater] ignored duplicate renderer restart install request');
            return false;
        }
        if (!rendererUpdaterState.readyToInstall) return false;
        if (debugPreviewMode) {
            closeAllDialogs();
            return true;
        }
        if (!canInstallUpdateInCurrentLocation()) {
            log('[updater] blocked restart install due to app location:', getAppBundlePath());
            showInstallLocationBlockedDialog(t);
            return false;
        }
        handleUpdateAction(log, t, 'restart-now');
        return true;
    });

    if (!hasUpdateConfig && !hasDevUpdateConfig && !devFeedUrl) {
        return {
            checkForUpdatesFromMenu: async () => {
                debugPreviewMode = false;
                showNotConfiguredDialog();
            },
            getUpdateChannel: () => activeUpdateChannel,
            setUpdateChannelFromMenu: async (channel: UpdateChannel) => {
                applyUpdateChannel(log, channel);
            },
            clearSkippedVersionFromMenu: () => {
                clearSkippedVersion();
            },
            openUpdateDialogDebug,
            startAutoUpdateChecks: () => {
                logWarn('[updater] auto update checks disabled: updater not configured');
            },
        };
    }

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = !manualLinuxPackage();
    applyUpdateChannel(log, getStoredOrDefaultUpdateChannel());

    autoUpdater.on('checking-for-update', () => {
        if (restartInstallCoordinator.isInFlight()) {
            log('[updater] ignored checking-for-update event while restart install is in flight');
            return;
        }
        debugPreviewMode = false;
        log('[updater] checking-for-update');
        checkInProgress = true;
        if (showCheckingDialog) {
            showCheckInProgress(locale, t);
        }
    });

    autoUpdater.on('update-available', (info: UpdateInfo) => {
        if (restartInstallCoordinator.isInFlight()) {
            log('[updater] ignored update-available event while restart install is in flight:', info.version);
            isManualCheck = false;
            closeAllDialogs();
            return;
        }
        debugPreviewMode = false;
        log('[updater] update-available:', info.version);
        checkInProgress = false;
        downloadCanceledByUser = false;
        availableVersion = info.version;

        if (rendererUpdaterState.readyToInstall && rendererUpdaterState.version === info.version) {
            log('[updater] update already downloaded for this version:', info.version);
            if (isManualCheck) {
                log('[updater] manual check found already-downloaded version, opening available dialog');
                showUpdateAvailable(locale, t, info);
            }
            isManualCheck = false;
            return;
        }

        if (compareVersions(info.version, app.getVersion()) <= 0) {
            logWarn('[updater] ignored non-newer version:', info.version, 'current:', app.getVersion());
            updateRendererUpdaterState({
                readyToInstall: false,
                version: null,
            });
            closeAllDialogs();
            isManualCheck = false;
            return;
        }

        if (isManualCheck) {
            log('[updater] manual check found update, opening available dialog:', info.version);
            showUpdateAvailable(locale, t, info);
            isManualCheck = false;
            return;
        }

        const skippedVersion = updaterPreferenceStore.get('skippedVersion');
        if (skippedVersion && skippedVersion === info.version) {
            log('[updater] skipped version detected, suppress prompt:', info.version);
            closeAllDialogs();
            return;
        }

        const remindUntil = updaterPreferenceStore.get('remindLaterUntil');
        if (remindUntil && Date.now() < remindUntil) {
            log('[updater] remind-later still active, suppress auto download until:', new Date(remindUntil).toISOString());
            return;
        }

        if (manualLinuxPackage()) {
            showUpdateAvailable(locale, t, info);
            return;
        }

        // Auto checks should always fetch the update package in background so renderer can show
        // "ready to install" state without extra user action.
        log('[updater] auto check found update, start silent background download');
        shouldAutoInstallAfterDownload = false;
        showDownloadProgressDialog = false;
        downloadInProgress = true;
        resetDownloadProgressTracking();
        autoUpdater.downloadUpdate().catch((error: unknown) => {
            downloadInProgress = false;
            shouldAutoInstallAfterDownload = false;
            showDownloadProgressDialog = false;
            resetDownloadProgressTracking();
            showUpdateError(logError, t, error, false);
        });
    });

    autoUpdater.on('update-not-available', (info: UpdateInfo) => {
        if (restartInstallCoordinator.isInFlight()) {
            log('[updater] ignored update-not-available event while restart install is in flight:', info.version);
            return;
        }
        debugPreviewMode = false;
        log('[updater] update-not-available:', info.version);
        checkInProgress = false;
        updateRendererUpdaterState({
            readyToInstall: false,
            version: null,
        });
        closeAllDialogs();
        if (isManualCheck) {
            showNoUpdateDialog(t);
        }
        isManualCheck = false;
    });

    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
        if (restartInstallCoordinator.isInFlight()) {
            return;
        }
        debugPreviewMode = false;
        if (downloadCanceledByUser) {
            return;
        }
        if (!downloadInProgress) {
            downloadInProgress = true;
        }
        if (showDownloadProgressDialog) {
            showDownloading(locale, t, progress);
            return;
        }
        latestDownloadProgressState = createDownloadingState(locale, t, progress);
    });

    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
        if (restartInstallCoordinator.isInFlight()) {
            log('[updater] ignored duplicate update-downloaded event while restart install is in flight:', info.version);
            return;
        }
        debugPreviewMode = false;
        log('[updater] update-downloaded:', info.version);
        downloadInProgress = false;
        isManualCheck = false;
        availableVersion = null;
        updaterPreferenceStore.set('remindLaterUntil', 0);
        const autoInstallNow = shouldAutoInstallAfterDownload && !downloadCanceledByUser;
        shouldAutoInstallAfterDownload = false;
        showDownloadProgressDialog = false;
        downloadCanceledByUser = false;
        resetDownloadProgressTracking();
        markUpdateReadyToInstall(log, info);
        if (autoInstallNow) {
            log('[updater] auto install enabled, restarting to install downloaded update');
            handleUpdateAction(log, t, 'restart-now');
        }
    });

    autoUpdater.on('error', (error: Error) => {
        if (restartInstallCoordinator.isInFlight()) {
            logWarn('[updater] ignored updater error while restart install is in flight:', error.message);
            return;
        }
        debugPreviewMode = false;
        stopDebugProgressTimer();
        checkInProgress = false;
        downloadInProgress = false;
        downloadCanceledByUser = false;
        shouldAutoInstallAfterDownload = false;
        showDownloadProgressDialog = false;
        isManualCheck = false;
        availableVersion = null;
        resetDownloadProgressTracking();
        closeAllDialogs();
        // Dialog is handled by the catch block at each call site (runCheckForUpdates,
        // downloadUpdate, etc.) to avoid duplicate dialogs, so always pass manual=false here.
        showUpdateError(logError, t, error, false);
    });

    app.on('before-quit', () => {
        if (restartInstallCoordinator.handleBeforeQuit()) {
            log('[updater] before-quit while restart install in flight');
        }
    });

    const clearAutoUpdateIntervalTimer = () => {
        if (!autoUpdateIntervalTimer) {
            return;
        }

        clearTimeout(autoUpdateIntervalTimer);
        autoUpdateIntervalTimer = null;
    };

    const scheduleNextAutoUpdateCheck = () => {
        if (!autoUpdateChecksStarted) {
            return;
        }

        clearAutoUpdateIntervalTimer();

        const intervalMs = getAutoUpdateIntervalMs(activeUpdateChannel);
        log('[updater] next background update check scheduled in(ms):', intervalMs, 'channel:', activeUpdateChannel);
        autoUpdateIntervalTimer = setTimeout(() => {
            void runCheckForUpdates(false, 'interval');
            scheduleNextAutoUpdateCheck();
        }, intervalMs);
    };

    const runCheckForUpdates = async (manual: boolean, source: 'menu' | 'startup' | 'interval' | 'focus' | 'channel-change') => {
        if (restartInstallCoordinator.isInFlight()) {
            logWarn('[updater] check ignored while restart install is in flight, source:', source);
            return;
        }

        if (checkInProgress || downloadInProgress) {
            if (manual) {
                if (downloadInProgress) {
                    log('[updater] manual check during active download, showing progress dialog');
                    showDownloadProgressDialog = true;
                    hasFocusedProgressDialogForCurrentDownload = false;
                    progressDialogDismissedForCurrentDownload = false;
                    const currentProgressState = latestDownloadProgressState ?? createDownloadPendingState(locale, t);
                    latestDownloadProgressState = currentProgressState;
                    showProgressDialog(currentProgressState, { focusOnShow: true });
                    hasFocusedProgressDialogForCurrentDownload = true;
                    return;
                }
                logWarn('[updater] check ignored: update flow already in progress');
                const options: MessageBoxOptions = {
                    type: 'info',
                    title: t('updater.title'),
                    message: t('updater.updateInProgress'),
                    buttons: [t('updater.ok')],
                    defaultId: 0,
                };
                const parentWindow = getMainWindow();
                if (parentWindow && !parentWindow.isDestroyed()) {
                    void dialog.showMessageBox(parentWindow, options);
                } else {
                    void dialog.showMessageBox(options);
                }
            }
            return;
        }

        try {
            lastCheckTime = Date.now();
            log('[updater] run check for updates, source:', source, 'manual:', manual);
            showCheckingDialog = manual;
            isManualCheck = manual;
            if (!manual) {
                downloadCanceledByUser = false;
            }
            await autoUpdater.checkForUpdates();
        } catch (error) {
            stopDebugProgressTimer();
            checkInProgress = false;
            downloadInProgress = false;
            downloadCanceledByUser = false;
            shouldAutoInstallAfterDownload = false;
            showDownloadProgressDialog = false;
            isManualCheck = false;
            availableVersion = null;
            resetDownloadProgressTracking();
            closeAllDialogs();
            showUpdateError(logError, t, error, manual);
        } finally {
            showCheckingDialog = false;
        }
    };

    const startAutoUpdateChecks = () => {
        if (autoUpdateChecksStarted) {
            return;
        }

        autoUpdateChecksStarted = true;
        autoUpdateStartupCheckPending = true;
        log(
            '[updater] schedule auto update checks, initial delay(ms):',
            INITIAL_AUTO_UPDATE_DELAY_MS,
            'interval(ms):',
            getAutoUpdateIntervalMs(activeUpdateChannel),
            'focus threshold(ms):',
            FOCUS_CHECK_THRESHOLD_MS,
        );

        autoUpdateStartupTimer = setTimeout(() => {
            autoUpdateStartupCheckPending = false;
            autoUpdateStartupTimer = null;
            void runCheckForUpdates(false, 'startup');
            scheduleNextAutoUpdateCheck();
        }, INITIAL_AUTO_UPDATE_DELAY_MS);

        app.on('browser-window-focus', () => {
            if (autoUpdateStartupCheckPending) {
                return;
            }

            if (Date.now() - lastCheckTime <= FOCUS_CHECK_THRESHOLD_MS) {
                return;
            }

            void runCheckForUpdates(false, 'focus');
            scheduleNextAutoUpdateCheck();
        });
    };

    return {
        checkForUpdatesFromMenu: async () => {
            debugPreviewMode = false;
            await runCheckForUpdates(true, 'menu');
        },
        getUpdateChannel: () => activeUpdateChannel,
        setUpdateChannelFromMenu: async (channel: UpdateChannel) => {
            if (channel === activeUpdateChannel) {
                return;
            }

            if (restartInstallCoordinator.isInFlight() || checkInProgress || downloadInProgress || rendererUpdaterState.readyToInstall) {
                const options: MessageBoxOptions = {
                    type: 'warning',
                    title: t('updater.title'),
                    message: t('updater.channelBusy'),
                    buttons: [t('updater.ok')],
                    defaultId: 0,
                };
                const parentWindow = getMainWindow();
                if (parentWindow) {
                    await dialog.showMessageBox(parentWindow, options);
                } else {
                    await dialog.showMessageBox(options);
                }
                return;
            }

            applyUpdateChannel(log, channel);
            scheduleNextAutoUpdateCheck();
            updaterPreferenceStore.set('skippedVersion', null);
            updaterPreferenceStore.set('remindLaterUntil', 0);

            const options: MessageBoxOptions = {
                type: 'info',
                title: t('updater.channelChanged'),
                message: t('updater.channelChangedDetail', {
                    channel: getChannelLabel(channel, t),
                }),
                buttons: [t('updater.ok')],
                defaultId: 0,
            };
            const parentWindow = getMainWindow();
            if (parentWindow) {
                await dialog.showMessageBox(parentWindow, options);
            } else {
                await dialog.showMessageBox(options);
            }

            await runCheckForUpdates(true, 'channel-change');
        },
        clearSkippedVersionFromMenu: () => {
            clearSkippedVersion();
        },
        openUpdateDialogDebug,
        startAutoUpdateChecks,
    };
}

export function setUpdaterLocale(locale: MainLocale) {
    currentLocale = locale;
}
