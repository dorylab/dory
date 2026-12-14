CREATE TABLE "work_provider_models" (
    "organization_id" text NOT NULL,
    "config_id" text NOT NULL,
    "provider" text NOT NULL,
    "models" jsonb NOT NULL,
    PRIMARY KEY ("organization_id", "config_id", "provider")
);
