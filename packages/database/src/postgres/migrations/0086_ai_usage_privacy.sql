-- Older servers can continue upserting these tables while the deployment rolls.
-- Strip content on INSERT and UPDATE, including conflicts with an existing request.
CREATE FUNCTION dory_ai_trace_privacy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.input_text := NULL;
    NEW.output_text := NULL;
    NEW.input_json := NULL;
    NEW.output_json := NULL;
    NEW.redacted := true;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dory_ai_trace_privacy BEFORE INSERT OR UPDATE ON ai_usage_traces
    FOR EACH ROW EXECUTE FUNCTION dory_ai_trace_privacy();
--> statement-breakpoint
-- Only non-negative integer counters are portable between Postgres and JavaScript.
CREATE FUNCTION dory_ai_counts(payload jsonb, fields text[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
    SELECT jsonb_object_agg(key, value)
    FROM jsonb_each(CASE WHEN jsonb_typeof(payload) = 'object' THEN payload ELSE '{}'::jsonb END)
    WHERE key = ANY(fields) AND jsonb_typeof(value) = 'number'
        AND value::text ~ '^[0-9]+$' AND value <= '9007199254740991'::jsonb
$$;
--> statement-breakpoint
-- Keep this allowlist aligned with @dory/shared/utils/ai-diagnostics.
CREATE FUNCTION dory_ai_event_privacy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    payload jsonb := NEW.usage_json;
    diagnostics jsonb := payload -> 'diagnostics';
    names jsonb := diagnostics -> 'toolNames';
    reason text := diagnostics ->> 'finishReason';
BEGIN
    NEW.error_message := NULL;
    IF NEW.error_code IS NOT NULL AND NEW.error_code !~ '^[45][0-9]{2}$' AND NEW.error_code NOT IN (
        'AI_QUOTA_EXCEEDED', 'AI_SETUP_REQUIRED', 'ACCESS_DENIED', 'SOURCE_UNAVAILABLE', 'EVIDENCE_REQUIRED', 'REPORT_CONFLICT',
        'DATABASE_REQUIRED', 'INVALID_FIELDS', 'EMPTY_RESULT', 'TRANSIENT', 'TOOL_FAILED', 'TOOL_INPUT_INVALID', 'INVALID_OUTPUT',
        'RATE_LIMITED', 'RATE_LIMIT', 'TIMEOUT', 'ABORTED', 'UPSTREAM_ERROR', 'INVALID_REQUEST', 'MODEL_ERROR', 'NETWORK_ERROR',
        'insufficient_quota', 'rate_limit_exceeded', 'invalid_api_key', 'model_not_found'
    ) THEN
        NEW.error_code := 'MODEL_ERROR';
    END IF;

    IF jsonb_typeof(names) = 'array' THEN
        SELECT jsonb_agg(name ORDER BY first_seen) INTO names FROM (
            SELECT name, min(position) AS first_seen
            FROM jsonb_array_elements_text(names) WITH ORDINALITY AS tools(name, position)
            WHERE name IN (
                'sqlRunner', 'exploreSchema', 'getSchemaGraph', 'listConnections', 'chartBuilder', 'readArtifact',
                'queryAttachment', 'readAttachment', 'searchAttachment', 'search_assets', 'read_asset', 'pluginSource', 'lanceDB',
                'createWorkReport', 'readWorkReport', 'updateWorkReport', 'finishAnalysis', 'publishProgress',
                'workWrite', 'workImport', 'pluginWrite', 'dory_read', 'dory_write', 'readBack', 'webSearch',
                'dory_run_readonly_sql', 'dory_explore_schema', 'dory_get_schema_graph', 'dory_list_connections',
                'dory_work_write', 'dory_plugin_write', 'dory_finish_work'
            )
            GROUP BY name
        ) AS known;
    ELSE
        names := NULL;
    END IF;
    diagnostics := COALESCE(dory_ai_counts(diagnostics, ARRAY['steps', 'retryCount', 'modelRetryCount']), '{}'::jsonb)
        || jsonb_strip_nulls(jsonb_build_object(
            'finishReason', CASE WHEN reason IN ('stop', 'length', 'content-filter', 'tool-calls', 'error', 'interrupted', 'other', 'unknown', 'abort') THEN reason END,
            'toolNames', names
        ));
    NEW.usage_json := NULLIF(
        COALESCE(dory_ai_counts(payload, ARRAY['inputTokens', 'outputTokens', 'totalTokens', 'reasoningTokens', 'cachedInputTokens']), '{}'::jsonb)
        || jsonb_strip_nulls(jsonb_build_object(
            'inputTokenDetails', dory_ai_counts(payload -> 'inputTokenDetails', ARRAY['noCacheTokens', 'cacheReadTokens', 'cacheWriteTokens']),
            'outputTokenDetails', dory_ai_counts(payload -> 'outputTokenDetails', ARRAY['textTokens', 'reasoningTokens']),
            'diagnostics', NULLIF(diagnostics, '{}'::jsonb)
        )), '{}'::jsonb);
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dory_ai_event_privacy BEFORE INSERT OR UPDATE ON ai_usage_events
    FOR EACH ROW EXECUTE FUNCTION dory_ai_event_privacy();
--> statement-breakpoint
UPDATE ai_usage_traces SET redacted = true
    WHERE NOT redacted OR input_text IS NOT NULL OR output_text IS NOT NULL
        OR input_json IS NOT NULL OR output_json IS NOT NULL;
--> statement-breakpoint
UPDATE ai_usage_events SET error_message = NULL
    WHERE error_message IS NOT NULL OR usage_json IS NOT NULL OR error_code IS NOT NULL;
