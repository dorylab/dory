# Use Dory retrieval models

Add `"minHostVersion": "0.40.1"` to the app manifest. Keep the previous package and catalog available to older installations. A host with a closed older permission schema cannot parse an AI-enabled release.

## Declare narrow backend methods

Keep non-AI methods independent. Add the following entries to `backend.methods` for a local page called `datasets`. The data source must advertise `readRerankFields` in `driver.methods` and negotiate it at runtime.

```json
{
    "listModels": { "views": ["datasets"], "permissions": ["ai.models.read"] },
    "embedQuery": { "views": ["datasets"], "permissions": ["ai.embed", "data.export"] },
    "rerankRows": {
        "views": ["datasets"],
        "permissions": ["ai.rerank", "data.export"],
        "driverMethods": ["readRerankFields"]
    }
}
```

Define the corresponding procedures in the app's shared contract. Route them to `ctx.ai.listModels({})`, `ctx.ai.embed(input)` and `ctx.ai.rerank(input)`. The latter two accept `AiEmbed` and `AiRerank` from `@getdory/app-backend`. The model list contains public `RetrievalModel` records. Treat IDs and revisions as opaque. Dory owns authentication and network requests. No custom HTTP binding is necessary.

## Ask before sending a query

Check `(await dory.app.getContext()).backend?.ai` to discover the current page's AI permissions. The returned set describes declared capabilities. Runtime grants and model availability are rechecked at execution. To configure models call `dory.ai.openSettings()`. Offer this on user interaction. For React use `ModelSelect` from `@getdory/app-ui`, filtered by purpose and optionally by dimensions.

```ts
const input = { table, version, modelId: model.id, revision: model.revision, text, column };
if (await dory.ai.authorize({ ...input, purpose: 'embedding' }, { signal })) {
    const vector = await dory.backend.invoke('embedQuery', input, { signal });
    // Check the vector space and dimensions before searching the pinned snapshot.
}
```

For reranking, authorize `{ purpose: 'rerank', table, version, modelId, revision, text, fields, candidateK }`. Then send `{ table, version, modelId, revision, text, fields, rowIds }` to the backend. The driver receives only `{ table, version, fields, rowIds }`. It must return a nonempty string for each row in the requested order. Read the selected text fields directly from the pinned snapshot. Limit projections to eight fields, 200 distinct candidate IDs, 4,096 UTF-8 bytes per document and 512 KiB in total. Reject unavailable rows and oversized text. Each returned score points to its original candidate by zero-based `index`.

Only run inference after an explicit user action. Handle denial, revocation and unavailable models without automatic retries. Avoid storing or logging queries, generated vectors or documents. A revision change requires fresh authorization.

## Test without credentials

Browser preview uses an ephemeral grant store and deterministic CPU-only fixtures. The embedding fixture `crc32-words-64` hashes lowercase whitespace-separated tokens with CRC32, accumulates counts modulo 64 and applies L2 normalization. The reranker `term-overlap` scores the fraction of distinct query words present in the projected document. Neither sends data outside the preview process. Use matching fixtures for tests and validate real provider consent separately on Desktop or Web.

## Verify an installed app

Build the Studio app from the matching SDK packages. In the Studio checkout, run `npm run retrieval` to create a separate LanceDB database. The indexed `words` table uses 64-dimensional deterministic vectors. The `sentences` table contains 512-dimensional sentence embeddings that were precomputed by Apple Natural Language. Its local adapter accepts the five bundled queries. The original images demo stays in its own directory.

From the Dory checkout, use the following checks with matching local packages. Each check creates a temporary profile or Compose project and an ephemeral test catalog. Test signing keys apply only to that run. The Desktop test requires macOS arm64. The Web test needs Docker, a local Dory image, PostgreSQL 17 Alpine and a matching Linux plugin package.

```sh
yarn workspace dory compile
node --import tsx scripts/acceptance/lance-playground-desktop.mjs ../lancedb-studio ../lancedb-studio/dist/2.1.0

docker build -t dory-app-center:retrieval-qa-local --build-arg VERSION=0.40.1 .
DORY_WEB_TEST_IMAGE=dory-app-center:retrieval-qa-local \
DORY_STUDIO_TEST_PACKAGE="$PWD/../lancedb-studio/dist/2.1.0" \
DORY_WEB_TEST_RETRIEVAL=1 \
node --import tsx scripts/acceptance/app-web-smoke.mjs ../lancedb-studio
```

Use an absolute path for the Web package directory when running Compose from a different project directory. The service runs inside the disposable Dory container on its loopback interface. The checks use synthetic text and require no external credentials.
