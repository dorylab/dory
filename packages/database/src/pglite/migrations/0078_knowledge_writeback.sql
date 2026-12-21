-- A missing connection must never turn a source-scoped definition into a global one.
-- The source can belong to either connections or knowledge_app_sources. Keep the
-- id for history, and require a live model-source binding for analysis and writes.
ALTER TABLE knowledge_sources
    DROP CONSTRAINT knowledge_sources_connection_id_fkey,
    ADD COLUMN current_revision integer;
--> statement-breakpoint
CREATE TABLE sql_handoffs (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text NOT NULL,
    chat_id text NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    project_id text,
    evidence jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    message_id text REFERENCES chat_messages(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX sql_handoffs_message ON sql_handoffs(message_id);
--> statement-breakpoint
CREATE INDEX sql_handoffs_chat ON sql_handoffs(chat_id);
--> statement-breakpoint
CREATE INDEX sql_handoffs_expiry ON sql_handoffs(expires_at) WHERE message_id IS NULL;
--> statement-breakpoint
CREATE TABLE knowledge_proposal_tasks (
    id text PRIMARY KEY REFERENCES sql_handoffs(id) ON DELETE CASCADE,
    context jsonb NOT NULL,
    status text NOT NULL DEFAULT 'waiting',
    lease_token text,
    lease_expires_at timestamptz,
    error text,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT knowledge_proposal_task_status CHECK (status IN ('waiting','queued','running','ready','skipped','failed'))
);
--> statement-breakpoint
CREATE INDEX knowledge_proposal_queue ON knowledge_proposal_tasks(status,lease_expires_at,created_at);
--> statement-breakpoint
CREATE TABLE knowledge_proposals (
    id text PRIMARY KEY,
    handoff_id text NOT NULL REFERENCES knowledge_proposal_tasks(id) ON DELETE CASCADE,
    position integer NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    payload jsonb NOT NULL,
    knowledge_model_id text,
    source_id text,
    source_version integer,
    CONSTRAINT knowledge_proposal_status CHECK (status IN ('pending','dismissed','saved'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_proposals_position ON knowledge_proposals(handoff_id,position);
--> statement-breakpoint
CREATE TABLE knowledge_source_versions (
    source_id text NOT NULL REFERENCES knowledge_sources(id) ON DELETE CASCADE,
    revision integer NOT NULL,
    organization_id text NOT NULL,
    knowledge_model_id text NOT NULL,
    file_name text NOT NULL,
    connection_id text,
    content_text text NOT NULL,
    sql_example jsonb,
    origin text NOT NULL,
    reason text,
    proposal_id text,
    restored_from integer,
    request_id text,
    fingerprint text,
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_id,revision),
    CONSTRAINT knowledge_version_revision CHECK (revision > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_version_request ON knowledge_source_versions(organization_id,created_by,request_id) WHERE request_id IS NOT NULL;
--> statement-breakpoint
-- Baseline only locally maintained Markdown. Imported connector items keep their
-- provider-managed revision and are never edited via a knowledge proposal.
WITH baseline AS (
    UPDATE knowledge_sources AS s SET current_revision = 1
    WHERE s.format = 'markdown'
      AND NOT EXISTS (SELECT 1 FROM knowledge_connector_items c WHERE c.knowledge_source_id = s.id)
    RETURNING s.*
)
INSERT INTO knowledge_source_versions(source_id,revision,organization_id,knowledge_model_id,file_name,connection_id,content_text,origin,created_at)
SELECT id, 1, organization_id, knowledge_model_id, file_name, connection_id, content_text, 'baseline', updated_at FROM baseline;
