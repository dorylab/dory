import { DuckDBBlobValue, JsonDuckDBValueConverter, type DuckDBValueConverter } from '@duckdb/node-api';

// DuckDB's JSON converter escapes non-printable bytes. Keep top-level BLOBs
// intact until Arrow serializes them to base64, including on Parquet reads.
export const duckDbResultValue: DuckDBValueConverter<unknown> = (value, type) =>
    value instanceof DuckDBBlobValue ? value.bytes : JsonDuckDBValueConverter(value, type, JsonDuckDBValueConverter);
