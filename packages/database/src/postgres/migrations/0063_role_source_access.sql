CREATE TABLE role_source_policies (
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    role text NOT NULL,
    policy jsonb NOT NULL,
    PRIMARY KEY (organization_id, role)
);
--> statement-breakpoint
CREATE TABLE source_access_tags (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX source_access_tag_name ON source_access_tags(organization_id, name);
--> statement-breakpoint
CREATE TABLE source_tag_assignments (
    tag_id text NOT NULL REFERENCES source_access_tags(id) ON DELETE CASCADE,
    connection_id text NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    PRIMARY KEY (tag_id, connection_id)
);
--> statement-breakpoint
INSERT INTO role_source_policies (organization_id, role, policy)
SELECT id, role, '{"mode":"all"}'::jsonb FROM organizations CROSS JOIN (VALUES ('member'), ('dataAnalyst'), ('viewer')) roles(role)
UNION ALL SELECT organization_id, role, '{"mode":"all"}'::jsonb FROM organization_roles;
--> statement-breakpoint
CREATE FUNCTION dory_remove_role_source_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' OR OLD.role IS DISTINCT FROM NEW.role THEN
        DELETE FROM role_source_policies WHERE organization_id = OLD.organization_id AND role = OLD.role;
    END IF;
    RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER remove_role_source_policy AFTER DELETE OR UPDATE OF role ON organization_roles FOR EACH ROW EXECUTE FUNCTION dory_remove_role_source_policy();
--> statement-breakpoint
CREATE FUNCTION dory_scope_origins(connection_id text, scope jsonb, evidence jsonb DEFAULT '[]') RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
    SELECT ARRAY(SELECT DISTINCT id FROM (
        SELECT connection_id AS id
        UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(scope->'connectionIds') = 'array' THEN scope->'connectionIds' ELSE '[]'::jsonb END)
        UNION ALL SELECT coalesce(item->>'connectionId', '') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(evidence) = 'array' THEN evidence ELSE '[]'::jsonb END) item
    ) origins WHERE id IS NOT NULL)
$$;
--> statement-breakpoint
ALTER TABLE works ADD COLUMN source_history text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE chat_sessions ADD COLUMN source_history text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE work_documents ADD COLUMN source_history text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE FUNCTION dory_record_scope_origins() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE origins text[];
BEGIN
    IF TG_TABLE_NAME = 'work_documents' THEN
        origins := dory_scope_origins(NULL, NEW.scope, NEW.content->'evidence');
    ELSE
        origins := dory_scope_origins(NEW.connection_id, NEW.metadata->'analysisScope');
    END IF;
    NEW.source_history := ARRAY(SELECT DISTINCT id FROM unnest(NEW.source_history || origins || CASE WHEN TG_OP = 'UPDATE' THEN OLD.source_history ELSE '{}' END) id ORDER BY id);
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER works_scope_history BEFORE INSERT OR UPDATE ON works FOR EACH ROW EXECUTE FUNCTION dory_record_scope_origins();
--> statement-breakpoint
CREATE TRIGGER chats_scope_history BEFORE INSERT OR UPDATE ON chat_sessions FOR EACH ROW EXECUTE FUNCTION dory_record_scope_origins();
--> statement-breakpoint
CREATE TRIGGER reports_scope_history BEFORE INSERT OR UPDATE ON work_documents FOR EACH ROW EXECUTE FUNCTION dory_record_scope_origins();
--> statement-breakpoint
UPDATE work_documents d SET source_history = ARRAY(
    SELECT DISTINCT id FROM work_document_versions v CROSS JOIN LATERAL unnest(dory_scope_origins(NULL, v.scope, v.content->'evidence')) id WHERE v.document_id = d.id
);
--> statement-breakpoint
UPDATE chat_sessions s SET source_history = ARRAY(
    SELECT DISTINCT m.connection_id FROM chat_messages m WHERE m.organization_id = s.organization_id AND m.session_id = s.id AND m.connection_id IS NOT NULL
);
--> statement-breakpoint
UPDATE works w SET source_history = ARRAY(
    SELECT e.connection_id FROM work_events e WHERE e.organization_id = w.organization_id AND e.work_id = w.work_id AND e.connection_id IS NOT NULL
    UNION SELECT r.connection_id FROM query_runs r WHERE r.organization_id = w.organization_id AND r.work_id = w.work_id AND r.connection_id IS NOT NULL
    UNION SELECT coalesce(r.connection_id,'') FROM result_sets r WHERE r.organization_id = w.organization_id AND r.work_id = w.work_id
    UNION SELECT unnest(s.source_history) FROM chat_sessions s WHERE s.organization_id = w.organization_id AND s.id = w.metadata->>'chatId'
);
--> statement-breakpoint
CREATE FUNCTION dory_record_child_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'chat_messages' THEN
        UPDATE chat_sessions SET source_history = array_append(source_history, NEW.connection_id)
          WHERE id = NEW.session_id AND organization_id = NEW.organization_id AND NEW.connection_id IS NOT NULL AND NOT NEW.connection_id = ANY(source_history);
    ELSIF NEW.work_id IS NOT NULL AND NEW.connection_id IS NOT NULL THEN
        UPDATE works SET source_history = array_append(source_history, NEW.connection_id)
          WHERE work_id = NEW.work_id AND organization_id = NEW.organization_id AND NOT NEW.connection_id = ANY(source_history);
    END IF;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER chat_message_origin AFTER INSERT OR UPDATE OF connection_id ON chat_messages FOR EACH ROW EXECUTE FUNCTION dory_record_child_source();
--> statement-breakpoint
CREATE TRIGGER work_event_origin AFTER INSERT OR UPDATE OF connection_id ON work_events FOR EACH ROW EXECUTE FUNCTION dory_record_child_source();
--> statement-breakpoint
CREATE TRIGGER work_result_origin AFTER INSERT OR UPDATE OF connection_id, work_id ON result_sets FOR EACH ROW EXECUTE FUNCTION dory_record_child_source();
--> statement-breakpoint
CREATE TRIGGER work_query_origin AFTER INSERT OR UPDATE OF connection_id, work_id ON query_runs FOR EACH ROW EXECUTE FUNCTION dory_record_child_source();
--> statement-breakpoint
CREATE FUNCTION dory_history_visible(team text, actor text, origins text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
    WITH principal AS (SELECT created_by_user_id, allowed_connection_ids FROM agent_principals WHERE id = actor AND organization_id = team AND enabled)
    SELECT coalesce((
        SELECT CASE WHEN m.role IN ('owner','admin') OR p.policy->>'mode' = 'all' THEN true
            WHEN p.policy->>'mode' = 'rules' THEN cardinality(origins) > 0 AND NOT EXISTS (
                SELECT 1 FROM unnest(origins) src WHERE NOT EXISTS (
                    SELECT 1 FROM connections c CROSS JOIN LATERAL jsonb_array_elements(p.policy->'rules') r
                    WHERE c.id = src AND c.organization_id = team AND c.deleted_at IS NULL
                      AND (jsonb_array_length(r->'connectionIds') + jsonb_array_length(r->'environments') + jsonb_array_length(r->'tagIds')) > 0
                      AND (r->'connectionIds' = '[]'::jsonb OR r->'connectionIds' ? c.id)
                      AND (r->'environments' = '[]'::jsonb OR r->'environments' ? c.environment)
                      AND (r->'tagIds' = '[]'::jsonb OR EXISTS (
                          SELECT FROM source_tag_assignments a JOIN source_access_tags t ON t.id = a.tag_id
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

--> statement-breakpoint
CREATE FUNCTION dory_artifact_origins(team text, artifact text) RETURNS text[] LANGUAGE sql STABLE AS $$
    SELECT ARRAY(SELECT DISTINCT id FROM unnest(
        array_remove(ARRAY[a.connection_id, r.connection_id], NULL) || coalesce(w.source_history,'{}') ||
        CASE WHEN coalesce(a.comparison_id,r.comparison_id,a.comparison_run_id,r.comparison_run_id) IS NOT NULL
            THEN ARRAY[coalesce(cr.configuration_snapshot #>> '{source,connectionId}',''),coalesce(cr.configuration_snapshot #>> '{target,connectionId}','')]
            ELSE '{}'::text[] END ||
        CASE WHEN r.attachment_source IS NOT NULL OR (a.work_id IS NOT NULL AND w.work_id IS NULL)
            OR (a.source_result_set_id IS NOT NULL AND r.id IS NULL) THEN ARRAY[''] ELSE '{}'::text[] END
    ) id)
    FROM artifacts a LEFT JOIN result_sets r ON r.id = a.source_result_set_id AND r.organization_id = a.organization_id
    LEFT JOIN comparison_runs cr ON cr.id = coalesce(a.comparison_run_id,r.comparison_run_id) AND cr.organization_id = a.organization_id
    LEFT JOIN works w ON w.work_id = coalesce(a.work_id,r.work_id) AND w.organization_id = a.organization_id
    WHERE a.organization_id = team AND a.id = artifact
$$;
--> statement-breakpoint
CREATE FUNCTION dory_sync_work_chat_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'works' THEN
        UPDATE chat_sessions SET source_history = source_history || NEW.source_history
          WHERE organization_id = NEW.organization_id AND id = NEW.metadata->>'chatId' AND NOT source_history @> NEW.source_history;
    ELSE
        UPDATE works SET source_history = source_history || NEW.source_history
          WHERE organization_id = NEW.organization_id AND metadata->>'chatId' = NEW.id AND NOT source_history @> NEW.source_history;
    END IF;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER sync_work_chat_history AFTER INSERT OR UPDATE OF source_history, metadata, connection_id ON works FOR EACH ROW EXECUTE FUNCTION dory_sync_work_chat_history();
--> statement-breakpoint
CREATE TRIGGER sync_chat_work_history AFTER INSERT OR UPDATE OF source_history, metadata, connection_id ON chat_sessions FOR EACH ROW EXECUTE FUNCTION dory_sync_work_chat_history();
--> statement-breakpoint
UPDATE chat_sessions s SET source_history = s.source_history || w.source_history
    FROM works w WHERE w.organization_id = s.organization_id AND w.metadata->>'chatId' = s.id AND NOT s.source_history @> w.source_history;

--> statement-breakpoint
CREATE FUNCTION dory_record_work_comparison() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE origins text[] := ARRAY[coalesce(NEW.configuration_snapshot #>> '{source,connectionId}',''), coalesce(NEW.configuration_snapshot #>> '{target,connectionId}','')];
BEGIN
    UPDATE works SET source_history = source_history || origins
        WHERE work_id = NEW.work_id AND organization_id = NEW.organization_id AND NOT source_history @> origins;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER comparison_work_scope_history AFTER INSERT OR UPDATE OF work_id, configuration_snapshot ON comparison_runs
    FOR EACH ROW WHEN (NEW.work_id IS NOT NULL) EXECUTE FUNCTION dory_record_work_comparison();
--> statement-breakpoint
UPDATE works w SET source_history = w.source_history || ARRAY(
    SELECT DISTINCT origin.id FROM comparison_runs cr CROSS JOIN LATERAL unnest(ARRAY[
        coalesce(cr.configuration_snapshot #>> '{source,connectionId}',''),coalesce(cr.configuration_snapshot #>> '{target,connectionId}','')]) AS origin(id)
    WHERE cr.organization_id = w.organization_id AND cr.work_id = w.work_id
) WHERE EXISTS (SELECT FROM comparison_runs cr WHERE cr.organization_id = w.organization_id AND cr.work_id = w.work_id);
--> statement-breakpoint
CREATE FUNCTION dory_record_report_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE origins text[];
BEGIN
    origins := dory_scope_origins(NULL, NEW.scope, NEW.content->'evidence');
    UPDATE work_documents SET source_history = source_history || origins
        WHERE id = NEW.document_id AND NOT source_history @> origins;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER report_revision_scope_history AFTER INSERT OR UPDATE OF scope, content ON work_document_versions
    FOR EACH ROW EXECUTE FUNCTION dory_record_report_revision();
