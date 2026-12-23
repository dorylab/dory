CREATE TABLE "work_action_approvals" (
    "id" text PRIMARY KEY,
    "session_id" text NOT NULL REFERENCES "chat_sessions"("id") ON DELETE CASCADE,
    "organization_id" text NOT NULL,
    "user_id" text NOT NULL,
    "work_id" text NOT NULL REFERENCES "works"("work_id") ON DELETE CASCADE,
    "request_id" text NOT NULL,
    "action_id" text NOT NULL,
    "fingerprint" text NOT NULL,
    "encrypted_input" text,
    "status" text NOT NULL,
    "result" jsonb,
    "reason" text,
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    UNIQUE("session_id", "request_id", "action_id", "fingerprint")
);
