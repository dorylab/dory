ALTER TABLE report_shares ADD COLUMN grant_config jsonb NOT NULL DEFAULT '{}',
    ADD COLUMN grant_revision integer NOT NULL DEFAULT 1,
    ADD COLUMN encrypted_token text;
--> statement-breakpoint
CREATE INDEX report_shares_inbox ON report_shares (organization_id, member_id, expires_at);
--> statement-breakpoint
CREATE TABLE work_shares (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text NOT NULL,
    chat_id text NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    member_id text REFERENCES members(id) ON DELETE CASCADE,
    title text NOT NULL,
    entries jsonb NOT NULL,
    ask boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX work_shares_inbox ON work_shares (organization_id, member_id, expires_at);
--> statement-breakpoint
CREATE TABLE report_share_events (
    id text PRIMARY KEY,
    share_id text NOT NULL REFERENCES report_shares(id) ON DELETE CASCADE,
    actor_id text,
    operation text NOT NULL,
    base_revision integer,
    saved_revision integer,
    created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX report_share_events_grant ON report_share_events (share_id, created_at);
--> statement-breakpoint
CREATE TABLE share_reader_states (
    share_id text NOT NULL,
    user_id text NOT NULL,
    draft jsonb,
    questions jsonb NOT NULL DEFAULT '[]',
    PRIMARY KEY (share_id, user_id)
);
--> statement-breakpoint
CREATE FUNCTION dory_forget_share_reader_states() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM share_reader_states WHERE share_id = OLD.id;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER purge_work_share_states AFTER DELETE ON work_shares FOR EACH ROW EXECUTE FUNCTION dory_forget_share_reader_states();
--> statement-breakpoint
CREATE TRIGGER purge_report_share_states AFTER DELETE OR UPDATE OF revoked_at ON report_shares FOR EACH ROW EXECUTE FUNCTION dory_forget_share_reader_states();
--> statement-breakpoint
CREATE FUNCTION dory_forget_archived_work_shares() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM work_shares WHERE chat_id = OLD.id;
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER purge_archived_work_shares AFTER UPDATE OF archived_at, user_id, organization_id ON chat_sessions
    FOR EACH ROW WHEN (NEW.archived_at IS NOT NULL OR NEW.user_id <> OLD.user_id OR NEW.organization_id <> OLD.organization_id)
    EXECUTE FUNCTION dory_forget_archived_work_shares();
