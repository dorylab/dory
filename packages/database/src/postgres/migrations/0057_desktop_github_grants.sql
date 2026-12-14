CREATE TABLE knowledge_github_grants (
    id text PRIMARY KEY,
    knowledge_model_id text NOT NULL REFERENCES knowledge_models(id) ON DELETE CASCADE,
    user_id text NOT NULL,
    installation_id text NOT NULL,
    connector_id text UNIQUE REFERENCES knowledge_connectors(id) ON DELETE CASCADE,
    tokens_encrypted text NOT NULL,
    picker_expires_at timestamptz NOT NULL
);
