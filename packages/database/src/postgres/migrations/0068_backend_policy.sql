CREATE TABLE app_backend_policy (
    organization_id text NOT NULL,
    app_id text NOT NULL,
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    enabled boolean NOT NULL,
    approved jsonb NOT NULL,
    PRIMARY KEY (organization_id, app_id)
);
