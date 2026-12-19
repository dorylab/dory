import { useTranslations } from 'next-intl';

// Actions and background sync jobs expose plain-text diagnostics, including in existing records.
// Keep their wire strings independent of changes to the English display copy.
const errorKeys = new Map<string, string>([
    ['Folder exceeds the 10,000 directory limit.', 'DirectoryLimit'],
    ['Select the original folder for this connection.', 'OriginalFolder'],
    ['Invalid local selection.', 'InvalidLocalSelection'],
    ['Folder exceeds the 50 MB sync limit.', 'TotalSizeLimit'],
    ['Drive selection unavailable.', 'DriveSelectionUnavailable'],
    ['Drive selection unavailable. Reopen the connection.', 'DriveReopen'],
    ['Authorize Google Drive first.', 'DriveAuthorize'],
    ['Google access has expired or been revoked. Reauthorize this connection.', 'DriveRevoked'],
    ['Google authorization expired. Start again.', 'DriveExpired'],
    ['Configure Google Drive OAuth and a persistent DS_SECRET_KEY on this deployment.', 'DriveConfigure'],
    ['Google Drive desktop OAuth client is not configured.', 'DriveDesktopConfigure'],
    ['Google Drive web OAuth client is not configured.', 'DriveWebConfigure'],
    ['Google Drive web OAuth callback URL is invalid.', 'DriveCallbackInvalid'],
    ['Google Drive requires a persistent DS_SECRET_KEY.', 'DriveKeyMissing'],
    ['Google authorization failed. Check the account grant and OAuth configuration.', 'DriveGrantFailed'],
    ['Dory could not reach the Google Drive API (www.googleapis.com). Check the server’s network connection and retry.', 'DriveNetwork'],
    ['Enable the Google Drive API in the OAuth client’s Google Cloud project, then retry.', 'DriveApiDisabled'],
    ['Google Drive item is unavailable.', 'DriveItemMissing'],
    ['The selected Google Drive folder is unavailable.', 'DriveFolderMissing'],
    ['The original Drive folder must be accessible to reconnect.', 'DriveOriginalFolder'],
    ['Google Drive returned an incomplete listing.', 'DriveIncompleteListing'],
    ['Invalid Drive folder ancestry.', 'DriveInvalidTree'],
    ['A selected Drive item is no longer available in this folder. Reopen the picker.', 'DriveItemMoved'],
    ['Google Drive returned an incomplete document.', 'DriveIncompleteDocument'],
    ['Google Drive folder exceeds the sync limit.', 'DriveSyncLimit'],
    ['Google Drive folder listing changed. Retry synchronization.', 'DriveListingChanged'],
    ['Use a Notion internal integration token owned by the workspace.', 'NotionToken'],
    ['Notion has restricted API access for this integration.', 'NotionUnavailable'],
    ['Notion integration token is invalid. Update the token.', 'NotionToken'],
    ['Update the Notion integration token to resume synchronization.', 'NotionToken'],
    ['A selected Notion page is unavailable. Check page access or update the selection.', 'NotionPage'],
    ['Notion rate limit reached.', 'NotionLimited'],
    ['Notion is temporarily unavailable.', 'NotionUnavailable'],
    ['Notion request timed out or could not connect.', 'NotionUnavailable'],
    ['Notion returned incomplete data. No knowledge content was changed.', 'NotionIncomplete'],
    ['Notion returned an invalid pagination cursor.', 'NotionIncomplete'],
    ['Notion synchronization exceeds the size limit. Select fewer or smaller pages.', 'NotionLimit'],
    ['Notion workspace mismatch or token changed. Reopen the connection.', 'NotionWorkspace'],
    ['Notion credential unavailable.', 'NotionWorkspace'],
    ['This Notion workspace is already connected. Edit its selection instead.', 'NotionExisting'],
    ['Select the existing Notion workspace to update its token.', 'NotionExisting'],
    ['Knowledge connector not found.', 'ConnectorNotFound'],
    ['Knowledge connector is unavailable.', 'ConnectorUnavailable'],
    ['Invalid GitHub connection session.', 'GitHubSessionInvalid'],
    ['GitHub connection session expired.', 'GitHubSessionExpired'],
    ['GitHub authorization expired. Reconnect GitHub in Dory.', 'Reconnect'],
    ['GitHub authorization failed. Reconnect GitHub in Dory.', 'Reconnect'],
    ['The selected repository is no longer available to this GitHub App installation.', 'GitHubInstallation'],
    ['Sync this folder from the device that selected it.', 'SyncFromDevice'],
    ['Knowledge synchronization failed.', 'SyncFailed'],
    ['GitHub connector unavailable.', 'GitHubConnector'],
    ['GitHub repository unavailable.', 'GitHubRepository'],
    ['The selected GitHub directory is unavailable.', 'GitHubDirectory'],
    ['A selected GitHub item is unavailable. Reopen the picker.', 'GitHubReopen'],
    ['The selected repository is not available to this GitHub App installation.', 'GitHubInstallation'],
    ['This GitHub connection session does not belong to the current workspace.', 'GitHubSession'],
    ['Invalid GitHub connector configuration.', 'GitHubConfig'],
    ['This repository is too large to browse recursively. Choose a smaller repository.', 'GitHubTooLarge'],
    ['Connector selection changed or is unavailable. Reopen the picker.', 'SelectionChanged'],
    ['Connector selection changed during synchronization.', 'SyncSelectionChanged'],
    ['Reconnect the knowledge connector before syncing.', 'Reconnect'],
    ['Select the local directory on this device to sync.', 'SelectOnDevice'],
]);

export function localizeConnectorError(message: string, t: (key: string, values?: Record<string, string>) => string) {
    const key = errorKeys.get(message);
    if (key) return t(key);
    const drive = /^Google Drive request failed \((\d{3})\)\. Check access to the selected folder\.$/.exec(message);
    if (drive) return t('DriveHttp', { status: drive[1] });
    const github = /^GitHub API request failed \((\d{3})\)\.$/.exec(message);
    if (github) return t('GitHubHttp', { status: github[1] });
    const token = /^GitHub installation token request failed \((\d{3})\)\.$/.exec(message);
    if (token) return t('GitHubTokenHttp', { status: token[1] });
    const setting = /^GitHub App is not configured: ([A-Z0-9_]+)$/.exec(message);
    if (setting) return t('GitHubConfigure', { setting: setting[1] });
    const size = /^([\s\S]+) exceeds the 10 MB knowledge-source limit\.$/.exec(message);
    if (size) return t('FileSizeLimit', { path: size[1] });
    const encoding = /^GitHub returned an unsupported encoding for ([\s\S]+)\.$/.exec(message);
    if (encoding) return t('GitHubEncoding', { path: encoding[1] });
    return message;
}

export function useConnectorError() {
    const t = useTranslations('Knowledge.Connections.Errors');
    return (error: string | Error) => {
        if (typeof error === 'string') return localizeConnectorError(error, t);
        if (error.name === 'NotAllowedError') return t('FolderPermission');
        if (error.name === 'NotFoundError') return t('FolderNotFound');
        return localizeConnectorError(error.message, t);
    };
}
