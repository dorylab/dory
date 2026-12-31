CREATE TABLE knowledge_learning_candidates (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text NOT NULL,
    kind text NOT NULL,
    scope text NOT NULL,
    connection_id text,
    native_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) <> 'app_' THEN connection_id END) STORED REFERENCES connections(id) ON DELETE CASCADE,
    app_connection_id text GENERATED ALWAYS AS (CASE WHEN left(connection_id, 4) = 'app_' THEN connection_id END) STORED REFERENCES knowledge_app_sources(id) ON DELETE CASCADE,
    object_target jsonb,
    knowledge_model_id text REFERENCES knowledge_models(id) ON DELETE CASCADE,
    source_model_id text REFERENCES knowledge_models(id) ON DELETE SET NULL,
    preference_key text,
    content_text text NOT NULL,
    rule_hash text NOT NULL,
    revision integer NOT NULL DEFAULT 1,
    origin text NOT NULL,
    impact text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    muted boolean NOT NULL DEFAULT false,
    skipped integer NOT NULL DEFAULT 0,
    remind_after timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    receipt jsonb,
    CONSTRAINT knowledge_candidate_state CHECK (
        revision > 0 AND skipped >= 0 AND origin IN ('chat','sql') AND impact IN ('hint','risk','result')
        AND status IN ('pending','documented','applied','ignored') AND (status <> 'applied' OR kind = 'preference')
    ),
    CONSTRAINT knowledge_candidate_scope CHECK (
        (kind = 'preference' AND scope = 'personal' AND preference_key IS NOT NULL AND connection_id IS NULL AND object_target IS NULL AND knowledge_model_id IS NULL AND source_model_id IS NULL)
        OR (connection_id IS NOT NULL AND object_target IS NOT NULL AND preference_key IS NULL AND
            ((kind = 'object' AND scope = 'object' AND knowledge_model_id IS NULL)
             OR (kind = 'business' AND ((scope = 'unassigned' AND knowledge_model_id IS NULL) OR (scope = 'model' AND knowledge_model_id IS NOT NULL)))))
    )
);
--> statement-breakpoint
CREATE INDEX idx_candidate_owner ON knowledge_learning_candidates(organization_id, user_id, connection_id, status, created_at);
--> statement-breakpoint
CREATE INDEX idx_candidate_rule ON knowledge_learning_candidates(organization_id, user_id, rule_hash);
--> statement-breakpoint
CREATE UNIQUE INDEX uidx_candidate_applied_preference ON knowledge_learning_candidates(organization_id, user_id, preference_key) WHERE status = 'applied';
--> statement-breakpoint
CREATE TABLE knowledge_candidate_sources (
    candidate_id text NOT NULL REFERENCES knowledge_learning_candidates(id) ON DELETE CASCADE,
    source_key text NOT NULL,
    PRIMARY KEY (source_key, candidate_id)
);
--> statement-breakpoint
CREATE INDEX idx_candidate_sources_candidate ON knowledge_candidate_sources(candidate_id);
--> statement-breakpoint
CREATE TABLE knowledge_candidate_decisions (
    organization_id text NOT NULL,
    user_id text NOT NULL,
    work_id text NOT NULL,
    analysis_id text NOT NULL,
    knowledge_model_id text,
    candidate_id text NOT NULL REFERENCES knowledge_learning_candidates(id) ON DELETE CASCADE,
    revision integer NOT NULL,
    choice text NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, user_id, work_id, analysis_id),
    CONSTRAINT knowledge_candidate_choice CHECK (choice IN ('pending','use','skip','mute'))
);
--> statement-breakpoint
CREATE INDEX idx_candidate_decisions_candidate ON knowledge_candidate_decisions(candidate_id);
