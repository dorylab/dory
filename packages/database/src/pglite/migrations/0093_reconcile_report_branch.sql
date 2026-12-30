-- The report branch previously used the timestamps of main migrations 0083-0085.
-- Restore only the source features skipped by databases upgraded from that branch.
DO $migration$
BEGIN
    IF to_regclass('uploaded_sources') IS NOT NULL THEN
        RETURN;
    END IF;

CREATE TABLE uploaded_sources (
    connection_id text PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
    member_id text REFERENCES members(id) ON DELETE SET NULL,
    revision text NOT NULL,
    generation integer NOT NULL DEFAULT 1,
    locked boolean NOT NULL DEFAULT false,
    tables jsonb NOT NULL
);
CREATE INDEX idx_uploaded_sources_member ON uploaded_sources(member_id);
END
$migration$;
--> statement-breakpoint
DO $migration$
BEGIN
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'knowledge_model_sources'::regclass AND attname = 'schema_inspection' AND NOT attisdropped) THEN
        RETURN;
    END IF;

ALTER TABLE knowledge_model_sources
    ADD COLUMN schema_inspection jsonb,
    ADD COLUMN schema_checked_at timestamptz,
    ADD COLUMN schema_next_check_at timestamptz,
    ADD COLUMN schema_schedule_user_id text,
    ADD COLUMN schema_lease_expires_at timestamptz,
    ADD COLUMN schema_lease_token text,
    ADD COLUMN schema_failure text;
CREATE INDEX idx_knowledge_model_sources_check ON knowledge_model_sources(schema_next_check_at);
END
$migration$;
--> statement-breakpoint
DO $migration$
BEGIN
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'result_sets'::regclass AND attname = 'plugin_source' AND NOT attisdropped) THEN
        RETURN;
    END IF;

ALTER TABLE result_sets ADD COLUMN plugin_source jsonb, ADD COLUMN plugin_replay text;
-- Apply the same source rules to plugin evidence as to the live connection directory.
CREATE OR REPLACE FUNCTION dory_history_visible(team text, actor text, origins text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
    WITH principal AS (SELECT created_by_user_id, allowed_connection_ids FROM agent_principals WHERE id = actor AND organization_id = team AND enabled)
    SELECT coalesce((
        SELECT CASE WHEN m.role IN ('owner','admin') OR p.policy->>'mode' = 'all' THEN true
            WHEN p.policy->>'mode' = 'rules' OR m.role = 'member' THEN cardinality(origins) > 0 AND NOT EXISTS (
                SELECT 1 FROM unnest(origins) src WHERE NOT EXISTS (
                    SELECT 1 FROM uploaded_sources u JOIN connections c ON c.id = u.connection_id
                    WHERE m.role = 'member' AND u.member_id = m.id AND u.connection_id = src
                      AND c.organization_id = team AND c.deleted_at IS NULL
                ) AND NOT EXISTS (
                    SELECT 1 FROM (
                        SELECT id, environment, false AS plugin FROM connections WHERE organization_id = team AND deleted_at IS NULL
                        UNION ALL
                        SELECT id, environment, true AS plugin FROM app_connections WHERE organization_id = team
                    ) c CROSS JOIN LATERAL jsonb_array_elements(p.policy->'rules') r
                    WHERE p.policy->>'mode' = 'rules' AND c.id = src
                      AND (jsonb_array_length(r->'connectionIds') + jsonb_array_length(r->'environments') + jsonb_array_length(r->'tagIds')) > 0
                      AND (r->'connectionIds' = '[]'::jsonb OR r->'connectionIds' ? c.id)
                      AND (r->'environments' = '[]'::jsonb OR r->'environments' ? c.environment)
                      AND (r->'tagIds' = '[]'::jsonb OR EXISTS (
                          SELECT FROM (
                              SELECT connection_id, tag_id FROM source_tag_assignments WHERE NOT c.plugin
                              UNION ALL
                              SELECT connection_id, tag_id FROM app_source_tag_assignments WHERE c.plugin
                          ) a JOIN source_access_tags t ON t.id = a.tag_id
                          WHERE a.connection_id = c.id AND t.organization_id = team AND r->'tagIds' ? t.id
                      ))
                )
            ) ELSE false END
        FROM members m LEFT JOIN role_source_policies p ON p.organization_id = m.organization_id AND p.role = m.role
        WHERE m.organization_id = team AND m.user_id = coalesce((SELECT created_by_user_id FROM principal),actor) AND coalesce(m.status,'active') = 'active'
          AND NOT EXISTS (SELECT FROM principal WHERE allowed_connection_ids IS NOT NULL AND
              (cardinality(origins) = 0 OR EXISTS (SELECT FROM unnest(origins) src WHERE NOT (allowed_connection_ids ? src))))
    ), false)
$$;
END
$migration$;
