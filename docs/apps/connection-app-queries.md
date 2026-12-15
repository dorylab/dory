# Connection app queries

The host resolves an authorized view and obtains current column metadata before calling `@dory/drivers/connection-app`. It must never accept a SQL statement, compiled object, database name or table name from a reader. The compiler takes the saved source, not a relation supplied by a query. Only the editor preview endpoint accepts a new table after the host's catalog check.

`compileAppQuery` and `compileAppPreview` produce parameterized SELECTs. `executeAppQuery` uses the normal audited connection and a generated query ID, with a 30 second deadline. The rendered `explain` string is for inspection or a new, unexecuted SQL Console tab. It includes the extra row used to determine if the query has a next page. Do not send SQL errors or credentials to the iframe.

## Semantics

- `from` and `to` are UTC Unix milliseconds. An event is included at `from` and excluded at `to`. `__dory_time` contains the exact epoch nanoseconds as a decimal string in the signed 64-bit Unix nanosecond range. Store numeric timestamps as integers and specify the unit. Native datetimes without a time zone follow the engine's interpretation. Use a consistent session time zone for naive timestamps.
- Filters and keyword search intersect. Keywords and contains use literal, case-insensitive substrings. Equality and IN compare string representations. Range filters accept numbers. Exists and notExists use SQL nullness.
- Paths are arrays. `["attrs","http.route"]` names a literal dotted key. `["attrs","http","route"]` traverses a nested object. The root must be a configured attributes field. On Doris 4.1.3 a VARIANT column may normalize a dotted key to a subcolumn when ingested, and rejects a record containing both forms of the same key. Use JSON when both paths must coexist. The driver uses native VARIANT subscripts on Doris. StarRocks 4.2.1 supports a VARIANT expression but does not allow it as a native OLAP table column. Its test table uses JSON.
- Pages default to 100 records and are limited to 200 rows and 4 MiB including a reserve for the envelope. An oversized single row returns `APP_QUERY_TOO_LARGE`. Project fewer columns to read it. Time and the text form of a non-null, unique key form the continuation point. Without such a key the fallback is limited to 10,000 rows and concurrent writes may shift offsets. A surrounding query without an ID cannot distinguish rows sharing an anchor timestamp.
- Histogram buckets start at `from`. Their width defaults to the range divided into about 80 buckets. Empty buckets are omitted. Top values exclude NULL and break count ties by value.

## Reproducing driver checks

From the Dory root, install workspace dependencies and build the protocol once. DuckDB uses a private temporary file. The other tests are opt-in and require **disposable local** services. Each creates a randomly named database, inserts 10,000 events, checks the same read paths and drops only that database.

```sh
yarn workspace @getdory/app-protocol build
yarn workspace @dory/drivers typecheck
yarn workspace @dory/drivers test:connection-app
```

One way to test each engine separately on Linux arm64 is below. Use available local ports. Wait for each engine to start, including its backend and disk reports for Doris and StarRocks. Check `SHOW BACKENDS` for a live backend and nonzero disk capacity. The mapped HTTP or MySQL port is only exposed on loopback.

```sh
docker run -d --rm --name discover-ch --user clickhouse -e CLICKHOUSE_LOG_LEVEL=error \
  -p 127.0.0.1:18123:8123 --entrypoint clickhouse \
  clickhouse/clickstack-local@sha256:d491739ed02217e736d509094b28dc001842adacb4de2b654c2cc83fe31662aa \
  server --config-file=/etc/clickhouse-server/config.xml
# Wait for the ClickHouse HTTP endpoint to accept requests.
DORY_DISCOVER_CLICKHOUSE_PORT=18123 yarn workspace @dory/drivers test:connection-app
docker stop discover-ch

docker run -d --rm --name discover-doris -p 127.0.0.1:19030:9030 apache/doris:all-in-one-4.1.3
docker exec discover-doris mysql -uroot -h127.0.0.1 -P9030 -e 'SHOW BACKENDS'
DORY_DISCOVER_DORIS_PORT=19030 yarn workspace @dory/drivers test:connection-app
docker stop discover-doris

docker run -d --rm --name discover-sr -p 127.0.0.1:29030:9030 \
  starrocks/allin1-ubuntu@sha256:70cebd049fbdc9b557b233841f51131b24f30ede0c3682122ee7a1dc69a2506d
docker exec discover-sr mysql -uroot -h127.0.0.1 -P9030 -e 'SHOW BACKENDS'
DORY_DISCOVER_STARROCKS_PORT=29030 yarn workspace @dory/drivers test:connection-app
docker stop discover-sr
```
