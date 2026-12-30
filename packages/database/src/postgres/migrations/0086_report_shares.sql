DO $migration$
BEGIN
    IF to_regclass('report_shares') IS NOT NULL THEN
        RETURN;
    END IF;

CREATE TABLE "report_shares" (
    "id" text PRIMARY KEY,
    "organization_id" text NOT NULL,
    "user_id" text NOT NULL,
    "document_id" text NOT NULL,
    "revision" integer NOT NULL,
    "version" integer NOT NULL,
    "layout" text NOT NULL,
    "kind" text NOT NULL,
    "member_id" text REFERENCES "members"("id") ON DELETE CASCADE,
    "origin" text,
    "token_hash" text NOT NULL UNIQUE,
    "title" text NOT NULL,
    "html" text NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "expires_at" timestamptz NOT NULL,
    "revoked_at" timestamptz,
    CONSTRAINT "report_shares_version" FOREIGN KEY ("document_id", "revision") REFERENCES "work_document_versions"("document_id", "revision") ON DELETE CASCADE,
    CONSTRAINT "report_shares_target" CHECK (
        (kind='member' AND member_id IS NOT NULL AND origin IS NULL)
        OR (kind='link' AND member_id IS NULL AND origin IS NULL)
        OR (kind='embed' AND member_id IS NULL AND origin IS NOT NULL)
    )
);
CREATE INDEX "report_shares_document" ON "report_shares" ("document_id", "created_at");
CREATE FUNCTION dory_revoke_report_shares() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE report_shares SET revoked_at = now(), html = '' WHERE document_id = OLD.id AND revoked_at IS NULL;
    RETURN NEW;
END $$;
CREATE TRIGGER revoke_archived_report_shares AFTER UPDATE OF archived_at, user_id, organization_id ON work_documents
    FOR EACH ROW WHEN (NEW.archived_at IS NOT NULL OR NEW.user_id <> OLD.user_id OR NEW.organization_id <> OLD.organization_id)
    EXECUTE FUNCTION dory_revoke_report_shares();
END
$migration$;
