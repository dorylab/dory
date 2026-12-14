-- Run in the built-in Hacker News Demo.
-- Explore different data types in a single VARIANT column.
-- Expand the value column in the sidebar to discover nested fields.
SELECT id, name, value
FROM main.variant_samples
ORDER BY id;
