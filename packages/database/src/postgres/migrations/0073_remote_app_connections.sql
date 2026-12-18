-- Older development databases used the same 0072 timestamp for the connection columns.
-- app_directories holds resource grants. Remote handles have a disjoint namespace.
CREATE TABLE IF NOT EXISTS app_remote_sources (
    handle text PRIMARY KEY REFERENCES app_directories(handle) ON DELETE CASCADE,
    credential text NOT NULL,
    CHECK (handle LIKE 'remote:%')
);
--> statement-breakpoint
ALTER TABLE app_connections ALTER COLUMN handle DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE app_connections ADD COLUMN IF NOT EXISTS remote jsonb;
--> statement-breakpoint
ALTER TABLE app_connections ADD COLUMN IF NOT EXISTS remote_secret text;
--> statement-breakpoint
ALTER TABLE app_connections DROP CONSTRAINT IF EXISTS app_connections_binding;
--> statement-breakpoint
ALTER TABLE app_connections ADD CONSTRAINT app_connections_binding CHECK (
    (handle IS NOT NULL AND remote IS NULL AND remote_secret IS NULL)
    OR (handle IS NULL AND remote IS NOT NULL AND remote_secret IS NOT NULL)
);
