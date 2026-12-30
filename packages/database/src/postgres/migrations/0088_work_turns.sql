DO $migration$
BEGIN
    IF to_regclass('work_turns') IS NOT NULL THEN
        RETURN;
    END IF;

CREATE TABLE "work_turns" (
    "request_id" text PRIMARY KEY,
    "session_id" text NOT NULL REFERENCES "chat_sessions"("id") ON DELETE CASCADE,
    "message_id" text NOT NULL,
    "ordinal" integer NOT NULL,
    "status" text NOT NULL,
    "response_id" text,
    "origin" jsonb,
    "steerable" boolean NOT NULL DEFAULT false,
    "steer_id" text,
    "steer_text" text,
    "steer_applied" boolean NOT NULL DEFAULT false,
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    "created_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "work_turns_status" CHECK (status in ('running','clarification','approval','completed','partial','failed','stopped','unknown'))
);
CREATE UNIQUE INDEX "work_turns_identity" ON "work_turns"("session_id","message_id");
CREATE UNIQUE INDEX "work_turns_order" ON "work_turns"("session_id","ordinal");
CREATE UNIQUE INDEX "work_turns_active" ON "work_turns"("session_id") WHERE status IN ('running','unknown');
CREATE UNIQUE INDEX "work_turns_redirect" ON "work_turns"("session_id","steer_id") WHERE steer_id IS NOT NULL;
END
$migration$;
