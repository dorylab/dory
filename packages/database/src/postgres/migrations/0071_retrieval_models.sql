-- Model-specific configuration only. Credentials stay on the provider.
CREATE TABLE retrieval_provider_models (
    organization_id text NOT NULL,
    config_id text NOT NULL REFERENCES organization_ai_providers(id) ON DELETE CASCADE,
    purpose text NOT NULL CHECK (purpose IN ('embedding', 'rerank')),
    protocol text NOT NULL CHECK (protocol IN ('openai', 'cohere', 'jina')),
    model text NOT NULL,
    dimensions integer CHECK (dimensions BETWEEN 1 AND 65536),
    enabled boolean NOT NULL DEFAULT true,
    is_default boolean NOT NULL DEFAULT false,
    PRIMARY KEY (organization_id, config_id, purpose, model),
    CHECK (NOT is_default OR enabled),
    CHECK ((purpose = 'embedding' AND protocol = 'openai') OR (purpose = 'rerank' AND protocol <> 'openai' AND dimensions IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX uniq_retrieval_provider_default ON retrieval_provider_models(organization_id, purpose) WHERE is_default;
--> statement-breakpoint
CREATE TABLE app_backend_ai_grants (
    organization_id text NOT NULL,
    app_id text NOT NULL,
    connection_id text NOT NULL,
    user_id text NOT NULL,
    policy text NOT NULL,
    max_candidates integer NOT NULL DEFAULT 0,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    PRIMARY KEY (organization_id, app_id, connection_id, user_id, policy)
);
