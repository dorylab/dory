# Google Drive knowledge connections

Open **Knowledge sources → Google Drive**, authorize a Google account, expand the file tree, check the folders or individual documents to share and choose **Sync selected items**. Each connection creates a read-only folder in **Documents**. Everyone who can read the knowledge base can read its synced content. **View in documents** opens that connection's folder.

After the first authorization, opening Google Drive again goes directly to the folder picker for the same Dory user, workspace and browser. One selection can include items from several branches. Selecting a folder includes future descendants. Expand it to exclude specific items or include a file inside an excluded folder. Use **Edit sync selection** on the connection to change its scope. Deselecting items removes their knowledge-base copies after the next successful sync. Use **Reconnect or change Google account** to renew access or choose another account.

## Deployment

Enable the Google Drive API, configure the consent screen and add the `drive.readonly` scope. Create separate OAuth clients for Web and Desktop. For beta testing, use a separate Google Cloud project and add the Google accounts as test users. [External apps in Testing](https://developers.google.com/identity/protocols/oauth2#expiration) receive refresh tokens for this scope that expire after seven days.

| Setting | Web self-hosting | Desktop |
| --- | --- | --- |
| OAuth client type | Web application | Desktop app |
| OAuth credentials | Set `GOOGLE_DRIVE_CLIENT_ID` and `GOOGLE_DRIVE_CLIENT_SECRET` on every Dory server. | Set `GOOGLE_DRIVE_DESKTOP_CLIENT_ID`. Include `GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET` only if required by this installed-app client. |
| Redirect | Register the exact HTTPS URL ending in `/api/knowledge/connectors/drive/callback` and set `GOOGLE_DRIVE_REDIRECT_URI` to that URL. HTTP localhost works for development. | Dory opens the system browser and uses PKCE with `http://127.0.0.1:<runtime-port>/api/knowledge/connectors/drive/callback`. Keep Dory running until authorization finishes. |
| `DS_SECRET_KEY` | Persistent base64-encoded 32-byte encryption key shared across replicas | Provided by the desktop runtime |

Run database migrations and restart Dory. The connection dialog checks the runtime configuration before opening Google. On success, return to the Dory window to select folders or files. Refresh tokens are encrypted in application storage.

### Packaging and upgrading Desktop

For macOS and Windows releases, configure the GitHub environment for the target channel (`beta` or `stable`). Set the variable `GOOGLE_DRIVE_DESKTOP_CLIENT_ID` and, if needed, the secret `GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET`. Both values are readable in the installer. Use only Google's **Desktop app** credentials. Keep the Web application secret on the server. Leave the stable environment unset until the production client is ready.

For local builds, supply those same desktop settings in the runtime environment or in the web workspace's build environment file. If an older Desktop deployment supplied a **Desktop app** client through `GOOGLE_DRIVE_CLIENT_ID` and `GOOGLE_DRIVE_CLIENT_SECRET`, move its values to the dedicated desktop variables before restarting. When switching OAuth clients, reconnect existing Drive connections. Desktop ignores the Web credentials and redirect URI.

## Permissions

Google classifies `https://www.googleapis.com/auth/drive.readonly` as a restricted scope. This scope grants read access across Drive. Dory reads document content within the saved selection for synchronization. Public external deployments must meet Google's verification requirements, including the security assessment when restricted data is stored or transmitted on a server. Confirm the requirements and exceptions for your deployment in [Google's Drive scope documentation](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).

## Synchronization

Dory exports Google Docs as Markdown and reads Markdown files directly. It follows subfolders and skips shortcuts. Each saved document links back to its original. A file keeps its Dory ID after renaming or moving within the selected folder. Each scan supports up to 5,000 documents, 10 MB per document and 50 MB total content.

The initial scan starts when the connection is saved. A persistent Web or Docker server schedules hourly updates. Desktop runs the same worker while Dory is open. On serverless deployments such as Vercel, initial and manual syncs are subject to the function timeout. Reliable hourly updates require a persistent worker. A failed or incomplete scan preserves the last successful content. Disconnecting removes the connection's copies from this knowledge base.

[Google Docs export formats](https://developers.google.com/workspace/drive/api/guides/ref-export-formats) · [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
