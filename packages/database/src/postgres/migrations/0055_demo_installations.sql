CREATE TABLE "demo_installations" (
    "organization_id" text NOT NULL,
    "version" integer NOT NULL,
    PRIMARY KEY ("organization_id", "version")
);
