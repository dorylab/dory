CREATE TABLE app_backend_documents (
    organization_id text NOT NULL,
    app_id text NOT NULL,
    connection_id text NOT NULL,
    user_id text NOT NULL,
    key text NOT NULL,
    document jsonb NOT NULL,
    bytes integer NOT NULL,
    version integer NOT NULL,
    expires_at timestamptz,
    PRIMARY KEY (organization_id, app_id, connection_id, user_id, key)
);
--> statement-breakpoint
CREATE TABLE app_backend_bindings (
    organization_id text NOT NULL,
    app_id text NOT NULL,
    owner text NOT NULL,
    service text NOT NULL,
    id text PRIMARY KEY,
    origin text NOT NULL,
    private_addresses jsonb NOT NULL,
    policy text NOT NULL,
    credential text,
    CONSTRAINT app_backend_service UNIQUE (organization_id, app_id, owner, service)
);
--> statement-breakpoint
CREATE TABLE app_backend_grants (
    binding_id text NOT NULL REFERENCES app_backend_bindings(id) ON DELETE CASCADE,
    connection_id text NOT NULL,
    user_id text NOT NULL,
    PRIMARY KEY (binding_id, connection_id, user_id)
);
--> statement-breakpoint
CREATE TABLE app_backend_audit (
    organization_id text NOT NULL,
    app_id text NOT NULL,
    connection_id text NOT NULL,
    user_id text NOT NULL,
    id text PRIMARY KEY,
    request_id text NOT NULL,
    method text NOT NULL,
    code text NOT NULL,
    target text,
    duration_ms integer NOT NULL,
    bytes integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX app_backend_activity ON app_backend_audit(organization_id, app_id, connection_id, user_id, created_at);
