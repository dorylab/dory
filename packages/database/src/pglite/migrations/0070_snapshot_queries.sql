-- References to installed app connections never contain driver credentials,
-- local paths or an executable connection. The host reauthorizes each action.
CREATE TABLE knowledge_app_sources (
    id text PRIMARY KEY CHECK (left(id, 4) = 'app_'),
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL,
    driver_id text NOT NULL
);
--> statement-breakpoint
-- Keep cascading foreign keys for both kinds of source, including preexisting
-- database connections, without creating placeholder rows in connections.
ALTER TABLE knowledge_model_sources
    DROP CONSTRAINT knowledge_model_sources_connection_id_fkey,
    ADD COLUMN native_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) <> 'app_' THEN connection_id END) STORED REFERENCES connections(id) ON DELETE CASCADE,
    ADD COLUMN app_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) = 'app_' THEN connection_id END) STORED REFERENCES knowledge_app_sources(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE knowledge_query_memberships
    DROP CONSTRAINT knowledge_query_memberships_source_connection_id_fkey,
    ADD COLUMN native_connection_id text GENERATED ALWAYS AS (CASE WHEN left(source_connection_id, 4) <> 'app_' THEN source_connection_id END) STORED REFERENCES connections(id) ON DELETE CASCADE,
    ADD COLUMN app_connection_id text GENERATED ALWAYS AS (CASE WHEN left(source_connection_id, 4) = 'app_' THEN source_connection_id END) STORED REFERENCES knowledge_app_sources(id) ON DELETE CASCADE;
--> statement-breakpoint
-- Only the pinned table names and versions belong to the shared SQL body.
-- Folder, tags and other collection context remain private to the owner.
ALTER TABLE saved_queries ADD COLUMN snapshot_context jsonb;
--> statement-breakpoint
CREATE OR REPLACE VIEW knowledge_verified_query_details AS
SELECT m.id, m.saved_query_id, m.knowledge_model_id, m.source_connection_id, q.title, m.question, q.sql_text AS sql,
    q.description, q.revision, m.source_type, m.source_id, m.created_by, m.updated_by, m.created_at,
    greatest(q.updated_at, m.updated_at) AS updated_at, q.snapshot_context AS context
FROM knowledge_query_memberships m JOIN saved_queries q ON q.id = m.saved_query_id;
