# Dory AI on Desktop

The first time you choose a feature that uses Dory AI, Desktop asks for permission to send questions, SQL, table schemas and result excerpts to Dory and its model provider. This applies to guests and signed-in accounts. Your choice covers all Dory AI features on this device. Automatic features such as SQL tab titles wait for approval.

Closing the prompt keeps Dory AI off and cancels the action. You can choose **Set up your own model** to open AI settings, add a provider and select a default model. You can enable or disable **Dory cloud AI** under **Settings → Profile**. Turning Dory AI off stops active requests. Workspace providers, local agents and self-hosted Web deployments use their own settings.

Desktop remembers each decision by user ID and cloud origin, including after you sign out. A new account or cloud origin starts with no decision. Signing out or switching users cancels active requests and clears the current trial credential. The desktop profile keeps earlier guest approvals when you upgrade.

## Model preview

When a guest opens **Settings → AI Providers** online, Desktop requests the public list of model names from `GET /api/ai/guest/models` without sending cookies, identifiers or workspace data. The cloud serves this endpoint only when guest AI is enabled. The preview shows models offered after sign-in. The trial still uses the deployment preset. Offline or older servers leave the trial controls available without a preview.

## Guest credentials

A cloud guest uses the anonymous session already bound to the desktop profile. A guest created offline keeps the local workspace, account and cookies. On the first approved generation after reconnecting, Desktop requests a separate 24-hour credential and saves it encrypted on the device. The hosted service accepts this credential only for model generation, streaming and workspace analysis. It grants no access to account settings, organizations, connections or billing.

## Cloud rollout

1. Run the normal application database migrations through `0069_guest_ai`. All serving replicas must share the same PostgreSQL database and a stable private `BETTER_AUTH_SECRET`. The PGlite migration supports single-instance testing.
2. Configure the existing hosted model provider and set `DORY_GUEST_AI_ENABLED=true` on the serving cloud deployment. Leave it unset for self-hosted deployments. The Desktop app uses its existing cloud endpoint. Never bundle a provider key or the cloud authentication secret into Desktop.
3. For reverse proxies outside Vercel, configure `DORY_GUEST_AI_TRUSTED_IP_HEADER` only when the proxy replaces that header with the actual client address and clients cannot reach the origin directly. Without an identified address, requests share one network budget.
4. Test first use, decline, re-enable, revoke and the UTC reset using sample data. Disable the flag to stop issuing and accepting trial credentials.

## Limits

| Scope | Default |
| --- | --- |
| Guest and installation | 500,000 input and output tokens combined per UTC day, 10 calls per minute, 2 in flight |
| Network | 1,000,000 tokens per UTC day, 100 calls per minute |
| Credential issuance | 3 per installation and 20 per network per minute |

Each model call in a Work task consumes a separate reservation. The server estimates input including tools, bounds the output by the remaining budget, then replaces estimates with provider usage when available. The final call can cross the daily limit if input was underestimated. Cancellation without provider usage uses the reserved input and estimates streamed output. An abandoned request holds a concurrency slot for up to 10 minutes and its token reservation until the UTC reset.

Desktop samples large schema, SQL and attachment query results before sending them to guest AI. The model sees a truncation notice and up to 16 KiB per result, with a 96 KiB sample budget across the prompt. Recent results take priority. The cloud applies the same limits before estimating usage. Local Work results and saved artifacts stay intact.

The trial tables store keyed hashes, token counts and timestamps. They exclude prompts, raw model results and plaintext credentials. Rotating the authentication secret invalidates the trial identifiers and can restart counters.
