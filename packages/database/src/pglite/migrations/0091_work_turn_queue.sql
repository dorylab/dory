DO $migration$
BEGIN
    IF to_regclass('work_turn_queue') IS NOT NULL THEN
        RETURN;
    END IF;

CREATE TABLE "work_turn_queue" (
    "session_id" text NOT NULL REFERENCES "chat_sessions"("id") ON DELETE CASCADE,
    "organization_id" text NOT NULL,
    "user_id" text NOT NULL,
    "revision" integer NOT NULL DEFAULT 0,
    "drafts" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "work_turn_queue_pk" PRIMARY KEY ("session_id", "organization_id", "user_id"),
    CONSTRAINT "work_turn_queue_items" CHECK (jsonb_typeof("drafts") = 'array' AND jsonb_array_length("drafts") <= 100)
);
END
$migration$;
