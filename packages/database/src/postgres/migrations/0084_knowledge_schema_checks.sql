ALTER TABLE knowledge_model_sources
    ADD COLUMN schema_inspection jsonb,
    ADD COLUMN schema_checked_at timestamptz,
    ADD COLUMN schema_next_check_at timestamptz,
    ADD COLUMN schema_schedule_user_id text,
    ADD COLUMN schema_lease_expires_at timestamptz,
    ADD COLUMN schema_lease_token text,
    ADD COLUMN schema_failure text;
--> statement-breakpoint
CREATE INDEX idx_knowledge_model_sources_check ON knowledge_model_sources(schema_next_check_at);
