CREATE TABLE "work_write_policies" (
    "organization_id" text PRIMARY KEY,
    "writable" boolean NOT NULL DEFAULT false,
    "allow_full" boolean NOT NULL DEFAULT false,
    "revision" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_write_sessions" (
    "session_id" text PRIMARY KEY REFERENCES "chat_sessions"("id") ON DELETE CASCADE,
    "organization_id" text NOT NULL,
    "user_id" text NOT NULL,
    "mode" text NOT NULL,
    "revision" text NOT NULL,
    "policy_revision" text NOT NULL,
    "targets" jsonb NOT NULL,
    "scope" jsonb,
    "request_id" text,
    "expanded" boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE TABLE "work_write_batches" (
    "id" text PRIMARY KEY,
    "session_id" text NOT NULL REFERENCES "work_write_sessions"("session_id") ON DELETE CASCADE,
    "request_id" text NOT NULL,
    "message_id" text NOT NULL,
    "work_id" text NOT NULL,
    "revision" text NOT NULL,
    "target" text NOT NULL,
    "connection_id" text NOT NULL,
    "connection" text NOT NULL,
    "database_name" text NOT NULL,
    "steps" jsonb NOT NULL,
    "status" text NOT NULL,
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    UNIQUE("session_id", "message_id", "connection_id", "database_name")
);
