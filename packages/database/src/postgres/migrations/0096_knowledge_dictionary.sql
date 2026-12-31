-- A null user identifies a shared entry. Personal entries never transfer their
-- author, activity or existence when someone adds the same object to the team.
CREATE TABLE knowledge_object_bindings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id text NOT NULL,
    knowledge_model_id text NOT NULL REFERENCES knowledge_models(id) ON DELETE CASCADE,
    connection_id text NOT NULL,
    user_id text,
    object_target jsonb NOT NULL,
    removed_at timestamptz,
    previous_source_id text REFERENCES knowledge_sources(id) ON DELETE SET NULL,
    CONSTRAINT knowledge_binding_previous_shared CHECK (previous_source_id IS NULL OR user_id IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_binding_shared ON knowledge_object_bindings(organization_id, knowledge_model_id, connection_id, object_target) WHERE user_id IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_binding_personal ON knowledge_object_bindings(organization_id, knowledge_model_id, connection_id, user_id, object_target) WHERE user_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE knowledge_object_memories ADD COLUMN visibility text NOT NULL DEFAULT 'personal',
    ADD CONSTRAINT knowledge_object_memory_visibility CHECK (visibility IN ('personal', 'team'));
--> statement-breakpoint
DROP INDEX knowledge_object_memory_rule;
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_object_memory_rule ON knowledge_object_memories(organization_id, user_id, connection_id, object_target, coalesce(knowledge_model_id, ''), rule_hash) WHERE visibility = 'personal';
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_object_team_rule ON knowledge_object_memories(organization_id, connection_id, object_target, coalesce(knowledge_model_id, ''), rule_hash) WHERE visibility = 'team';
--> statement-breakpoint
-- Only explicitly scoped legacy records can supply a knowledge base. Keep
-- connection-wide memories and all legacy Markdown/version rows in place.
WITH old_objects AS (
    SELECT organization_id, knowledge_model_id, connection_id, NULL::text AS user_id, object_target
    FROM knowledge_sources WHERE connection_id IS NOT NULL AND object_target IS NOT NULL
    UNION
    SELECT organization_id, knowledge_model_id, connection_id, user_id, object_target
    FROM knowledge_object_memories WHERE knowledge_model_id IS NOT NULL
    UNION
    SELECT organization_id, knowledge_model_id, connection_id, NULL::text, '{"objectType":"connection","database":"","schema":null,"table":null}'::jsonb
    FROM knowledge_memories WHERE knowledge_model_id IS NOT NULL
)
INSERT INTO knowledge_object_bindings (organization_id, knowledge_model_id, connection_id, user_id, object_target)
SELECT DISTINCT o.organization_id, o.knowledge_model_id, o.connection_id, o.user_id, path.target
FROM old_objects o
JOIN knowledge_models m ON m.id = o.knowledge_model_id AND m.organization_id = o.organization_id
CROSS JOIN LATERAL (VALUES
    (o.object_target),
    ('{"objectType":"connection","database":"","schema":null,"table":null}'::jsonb),
    (CASE WHEN o.object_target->>'database' <> '' THEN jsonb_build_object('database', o.object_target->>'database', 'schema', NULL, 'table', NULL) END),
    (CASE WHEN o.object_target->>'schema' IS NOT NULL THEN jsonb_build_object('objectType','schema','database',o.object_target->>'database','schema',o.object_target->>'schema','table',NULL) END)
) path(target)
WHERE path.target IS NOT NULL
ON CONFLICT DO NOTHING;
