ALTER TABLE knowledge_sources ADD COLUMN object_target jsonb,
    ADD CONSTRAINT knowledge_object_document CHECK (object_target IS NULL OR (connection_id IS NOT NULL AND format = 'markdown' AND system_role IS NULL AND folder_id IS NULL));
--> statement-breakpoint
CREATE UNIQUE INDEX uidx_knowledge_sources_object ON knowledge_sources(knowledge_model_id, connection_id, object_target) WHERE object_target IS NOT NULL;
--> statement-breakpoint
CREATE TABLE knowledge_object_memories (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text NOT NULL,
    knowledge_model_id text REFERENCES knowledge_models(id) ON DELETE CASCADE,
    connection_id text NOT NULL,
    native_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) <> 'app_' THEN connection_id END) STORED REFERENCES connections(id) ON DELETE CASCADE,
    app_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) = 'app_' THEN connection_id END) STORED REFERENCES knowledge_app_sources(id) ON DELETE CASCADE,
    object_target jsonb NOT NULL,
    content_text text NOT NULL,
    rule_hash text NOT NULL,
    origin text NOT NULL,
    revision integer NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT knowledge_object_memory_revision CHECK (revision > 0),
    CONSTRAINT knowledge_object_memory_origin CHECK (origin IN ('manual','sql','chat'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_object_memory_rule ON knowledge_object_memories(organization_id, user_id, connection_id, object_target, coalesce(knowledge_model_id, ''), rule_hash);
--> statement-breakpoint
CREATE TABLE knowledge_object_memory_requests (
    request_key text PRIMARY KEY,
    fingerprint text NOT NULL,
    memory_id text REFERENCES knowledge_object_memories(id) ON DELETE SET NULL,
    revision integer NOT NULL
);
