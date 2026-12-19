CREATE TABLE work_projects (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    instructions text NOT NULL DEFAULT '',
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT work_projects_owner_id UNIQUE (organization_id, user_id, id),
    CONSTRAINT work_projects_name CHECK (length(trim(name)) BETWEEN 1 AND 120),
    CONSTRAINT work_projects_instructions CHECK (length(instructions) <= 8000)
);
--> statement-breakpoint
CREATE INDEX work_projects_owner_updated ON work_projects (organization_id, user_id, updated_at);
--> statement-breakpoint
-- Resource removal must leave a repairable selection, even after a hard delete.
CREATE TABLE work_project_connections (
    project_id text NOT NULL REFERENCES work_projects(id) ON DELETE CASCADE,
    connection_id text NOT NULL,
    databases text[],
    position integer NOT NULL,
    PRIMARY KEY (project_id, connection_id)
);
--> statement-breakpoint
CREATE TABLE work_project_knowledge_models (
    project_id text NOT NULL REFERENCES work_projects(id) ON DELETE CASCADE,
    knowledge_model_id text NOT NULL,
    position integer NOT NULL,
    PRIMARY KEY (project_id, knowledge_model_id)
);
--> statement-breakpoint
ALTER TABLE chat_sessions
    ADD COLUMN project_id text,
    ADD CONSTRAINT chat_sessions_work_project FOREIGN KEY (organization_id, user_id, project_id)
        REFERENCES work_projects(organization_id, user_id, id),
    ADD CONSTRAINT chat_sessions_global_project CHECK (project_id IS NULL OR type = 'global');
--> statement-breakpoint
CREATE INDEX chat_sessions_project ON chat_sessions (organization_id, user_id, project_id) WHERE project_id IS NOT NULL;
--> statement-breakpoint
-- The existing session, Work and report history triggers use this function.
-- Knowledge origins participate in visibility checks without granting query access.
CREATE OR REPLACE FUNCTION dory_scope_origins(connection_id text, scope jsonb, evidence jsonb DEFAULT '[]') RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
    SELECT ARRAY(SELECT DISTINCT id FROM (
        SELECT connection_id AS id
        UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(scope->'connectionIds') = 'array' THEN scope->'connectionIds' ELSE '[]'::jsonb END)
        UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(scope->'knowledgeSourceIds') = 'array' THEN scope->'knowledgeSourceIds' ELSE '[]'::jsonb END)
        UNION ALL SELECT coalesce(item->>'connectionId', '') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(evidence) = 'array' THEN evidence ELSE '[]'::jsonb END) item
    ) origins WHERE id IS NOT NULL)
$$;
