-- This is separate from knowledge_sources even if an ordinary file is called MEMORY.md.
CREATE TABLE knowledge_memories (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text,
    knowledge_model_id text REFERENCES knowledge_models(id) ON DELETE CASCADE,
    connection_id text NOT NULL,
    native_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) <> 'app_' THEN connection_id END) STORED REFERENCES connections(id) ON DELETE CASCADE,
    app_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) = 'app_' THEN connection_id END) STORED REFERENCES knowledge_app_sources(id) ON DELETE CASCADE,
    revision integer NOT NULL,
    CONSTRAINT knowledge_memory_owner CHECK ((user_id IS NULL) <> (knowledge_model_id IS NULL)),
    CONSTRAINT knowledge_memory_revision CHECK (revision > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_memory_personal ON knowledge_memories(organization_id,user_id,connection_id) WHERE user_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_memory_team ON knowledge_memories(organization_id,knowledge_model_id,connection_id) WHERE knowledge_model_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE knowledge_memory_versions (
    memory_id text NOT NULL REFERENCES knowledge_memories(id) ON DELETE CASCADE,
    revision integer NOT NULL,
    content_text text NOT NULL,
    origin text NOT NULL,
    restored_from integer,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    request_id text NOT NULL,
    fingerprint text NOT NULL,
    PRIMARY KEY (memory_id,revision),
    CONSTRAINT knowledge_memory_version_revision CHECK (revision > 0),
    CONSTRAINT knowledge_memory_origin CHECK (origin IN ('manual','learning','suggestion','publish','restore'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_memory_request ON knowledge_memory_versions(memory_id,created_by,request_id);
--> statement-breakpoint
CREATE TABLE knowledge_memory_claims (
    organization_id text NOT NULL,
    user_id text NOT NULL,
    connection_id text NOT NULL,
    key_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (organization_id,user_id,connection_id,key_hash)
);
--> statement-breakpoint
CREATE INDEX knowledge_memory_claim_expiry ON knowledge_memory_claims(expires_at);
--> statement-breakpoint
CREATE INDEX idx_query_audit_personal_console ON query_audit(organization_id,user_id,connection_id,created_at,id);
