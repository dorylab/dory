# LanceDB Studio 2.0 in Dory

Upgrade the host, Web or Desktop UI, and the Studio app together. Build the host with the matching app-protocol and app-host workspaces. A Studio package alone cannot add storage profiles, the restricted DuckDB service, the download bridge or Agent tools to older hosts. The public Kit's local fixture preview does not bind managed storage.

## Configure S3 or MinIO

A trusted administrator sets `DORY_APP_OBJECT_STORES_FILE` in the host process to the absolute path of a JSON array. Keep the profiles and each credentials file outside any app, dataset or static directory. Use regular files readable only by the service user (for example, mode 0600). Both kinds of file are limited to 1 MiB. The following example contains two independent bindings.

```json
[
    {
        "appId": "dory.lancedb-studio",
        "label": "Image review",
        "location": { "bucket": "review-data", "region": "us-east-1", "prefix": "release/v1", "pathStyle": false },
        "credentialsFile": "/run/dory-private/images.json"
    },
    {
        "appId": "dory.lancedb-studio",
        "label": "Evaluation",
        "location": {
            "bucket": "evaluation",
            "region": "us-east-1",
            "prefix": "",
            "pathStyle": true,
            "endpoint": "https://minio.example.org"
        },
        "credentialsFile": "/run/dory-private/eval.json"
    }
]
```

Each credentials file contains JSON string fields `accessKeyId` and `secretAccessKey`, plus `sessionToken` when using temporary credentials. The trusted native driver receives these fields at connection time. Give its identity only the list and read access needed for the chosen bucket and prefix. The driver runs with local OS privileges. Keep the deployment and its installed drivers trusted.

Use a prefix containing Lance tables, with no leading or trailing slash. Use an empty prefix for the bucket root. Omit the endpoint for AWS. A custom endpoint must be an HTTPS origin without path, query or trailing slash. HTTP is allowed only for loopback tests. At most 128 profiles can be loaded. Invalid profile configuration hides all managed object stores. A missing or invalid credentials file prevents connecting to that profile.

1. On self-hosted Web, select the available profile in the LanceDB Studio connection form. Saving binds the profile to the current organization. On Desktop, expose profiles only on machines where users with connection creation or edit access may use them.
2. Create a LanceDB connection, select the profile and verify the displayed location before testing it. The browser receives location metadata and a handle. A user cannot pass replacement credentials or a destination URL through the form.
3. Replace credentials at the same path and reconnect to rotate keys. A changed app ID, bucket, prefix, endpoint, region, addressing style or credentials path changes the handle. Select the updated profile when creating or editing the connection.

## Work access to local tables

On hosts with [Work plugin access](work.md), LanceDB Studio 1.2.0 advertises single-row insert, update and delete operations for local connections. Managed object storage remains read-only. Work requires the latest table version. For updates and deletes, read the target with `queryRows` and use the returned internal `rowId` at that version. Read the latest version again after each change. Avoid concurrent writers in other processes, since the version check and the mutation are separate SDK calls.

## Read-only features

- Open SQL Console from the Dory sidebar or choose **Open in SQL Console** for a specific dataset snapshot. The host must grant SQL reads. Select tables from the current connection and a version for each. One SELECT or nonrecursive WITH query runs in a fresh in-memory DuckDB instance. Only supported scalar columns and allowed functions are available. Source limits are four tables, 200,000 rows and 64 MiB combined. The UI returns at most 1,000 rows. Oversized inputs are rejected before reporting aggregates.
- The native editor, result table, charts and query history use the versions selected in each tab. Changing a version clears the previous result. Reopening a saved query restores its table versions. The result menu can export inline rows as CSV or JSON.
- Downloads require a host confirmation. Review manifests refer to snapshot-specific row IDs. Export only selected scalar fields to CSV or JSONL. The host limits the download payload to 4 MiB.
- The Agent and MCP tool `dory_lancedb` uses an authorized work context. Start with `list_connections`, `list_tables` and `describe`. Use `query` to find a seed row ID, then `search` or `compare_search` with the same snapshot. Each query requests up to eight columns and twenty rows. The tool accepts structured filters and retrieval parameters. It cannot execute SQL, access raw storage credentials or write data. When available, search responses include a Studio replay URL scoped to the user and connection for one hour. An expired replay requires a new search.
