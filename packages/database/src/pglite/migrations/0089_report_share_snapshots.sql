ALTER TABLE report_shares
    ADD COLUMN source_kind text NOT NULL DEFAULT 'document',
    ADD COLUMN snapshot jsonb,
    ALTER COLUMN document_id DROP NOT NULL,
    ADD CONSTRAINT report_shares_source CHECK (
        (source_kind='document' AND document_id IS NOT NULL AND snapshot IS NULL)
        OR (((source_kind='web_snapshot' AND document_id IS NOT NULL) OR (source_kind='desktop_snapshot' AND document_id IS NULL))
            AND kind IN ('member','link')
            AND ((revoked_at IS NULL AND snapshot IS NOT NULL AND snapshot @> '{"schemaVersion":1}'::jsonb AND html <> '')
                OR (revoked_at IS NOT NULL AND snapshot IS NULL)))
    ),
    ADD CONSTRAINT report_shares_snapshot_grant CHECK (
        source_kind='document' OR revoked_at IS NOT NULL OR (
            grant_config @> '{"role":"viewer","actions":[]}'::jsonb
            AND grant_config - 'role' - 'actions' - 'locale' = '{}'::jsonb
            AND grant_config->'actions' <@ CASE kind WHEN 'member' THEN '["ask","download"]'::jsonb ELSE '["download"]'::jsonb END
        )
    );
--> statement-breakpoint
CREATE INDEX report_shares_author ON report_shares (organization_id, user_id, created_at);
--> statement-breakpoint
CREATE INDEX report_shares_expiry ON report_shares (expires_at) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE report_share_operations (
    organization_id text NOT NULL,
    user_id text NOT NULL,
    operation_id text NOT NULL,
    source_kind text NOT NULL,
    digest text,
    share_id text UNIQUE,
    expires_at timestamptz,
    terminated_at timestamptz,
    PRIMARY KEY (organization_id, user_id, operation_id),
    CONSTRAINT report_share_operations_source CHECK (source_kind IN ('web_snapshot','desktop_snapshot')),
    CONSTRAINT report_share_operations_status CHECK (terminated_at IS NOT NULL OR (share_id IS NOT NULL AND digest IS NOT NULL AND expires_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE report_share_devices (
    id text PRIMARY KEY,
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    user_id text,
    organization_id text,
    token_hash text UNIQUE,
    token_expires_at timestamptz,
    CONSTRAINT report_share_devices_member FOREIGN KEY (organization_id, user_id)
        REFERENCES members(organization_id, user_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX report_share_devices_expiry ON report_share_devices ((coalesce(token_expires_at, expires_at)));
--> statement-breakpoint
CREATE TABLE report_share_bindings (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    user_id text NOT NULL,
    origin text NOT NULL,
    remote_user_id text NOT NULL,
    remote_organization_id text NOT NULL,
    label text NOT NULL,
    credential_encrypted text,
    active boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE UNIQUE INDEX report_share_bindings_target ON report_share_bindings (organization_id, user_id, origin, remote_organization_id, remote_user_id);
--> statement-breakpoint
CREATE UNIQUE INDEX report_share_bindings_active ON report_share_bindings (organization_id, user_id) WHERE active;
--> statement-breakpoint
CREATE UNIQUE INDEX report_share_bindings_owner ON report_share_bindings (organization_id, user_id, id);
--> statement-breakpoint
CREATE TABLE report_share_uploads (
    organization_id text NOT NULL,
    user_id text NOT NULL,
    operation_id text NOT NULL,
    document_id text NOT NULL,
    revision integer NOT NULL,
    binding_id text NOT NULL,
    digest text NOT NULL,
    title text NOT NULL,
    kind text NOT NULL,
    expires_at timestamptz NOT NULL,
    share_id text,
    state text NOT NULL DEFAULT 'uploading',
    attempts integer NOT NULL DEFAULT 0,
    retry_at timestamptz NOT NULL DEFAULT now(),
    lease_id text,
    lease_until timestamptz,
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, user_id, operation_id),
    CONSTRAINT report_share_uploads_owner FOREIGN KEY (organization_id, user_id, binding_id)
        REFERENCES report_share_bindings(organization_id, user_id, id),
    CONSTRAINT report_share_uploads_state CHECK (state IN ('uploading','active','revoking','revoked') AND (state <> 'active' OR share_id IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX report_share_uploads_document ON report_share_uploads (document_id, revision);
--> statement-breakpoint
CREATE INDEX report_share_uploads_due ON report_share_uploads (retry_at) WHERE state = 'revoking';
--> statement-breakpoint
-- Keep the 0086 reader-state cleanup trigger. Scrub recoverable material on every revocation path,
-- including the existing archive trigger and writers from an earlier deployment.
CREATE FUNCTION dory_clear_report_share() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.revoked_at IS NOT NULL THEN
        NEW.snapshot := NULL;
        NEW.html := '';
        NEW.encrypted_token := NULL;
        NEW.password_hash := NULL;
        NEW.grant_config := '{}'::jsonb;
    END IF;
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER clear_report_share BEFORE UPDATE OF revoked_at ON report_shares
    FOR EACH ROW EXECUTE FUNCTION dory_clear_report_share();
--> statement-breakpoint
UPDATE report_shares SET revoked_at = revoked_at
    WHERE revoked_at IS NOT NULL AND (encrypted_token IS NOT NULL OR grant_config <> '{}'::jsonb);
--> statement-breakpoint
-- Retain a tombstone even when the member or local version FK deletes the grant.
CREATE FUNCTION dory_finish_report_share() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.source_kind <> 'document' AND (TG_OP = 'DELETE' OR NEW.revoked_at IS NOT NULL) THEN
        UPDATE report_share_operations SET terminated_at = now(), digest = NULL
            WHERE share_id = OLD.id AND terminated_at IS NULL;
    END IF;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER finish_report_share AFTER DELETE OR UPDATE OF revoked_at ON report_shares
    FOR EACH ROW EXECUTE FUNCTION dory_finish_report_share();
--> statement-breakpoint
-- Both the report UPDATE and the initial upload reservation serialize on the document row.
CREATE OR REPLACE FUNCTION dory_revoke_report_shares() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE report_shares SET revoked_at = now() WHERE document_id = OLD.id AND revoked_at IS NULL;
    UPDATE report_share_uploads SET state = 'revoking', retry_at = now()
        WHERE document_id = OLD.id AND state IN ('uploading','active');
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION dory_queue_version_revocations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE report_share_uploads SET state = 'revoking', retry_at = now()
        WHERE document_id = OLD.document_id AND revision = OLD.revision AND state IN ('uploading','active');
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER queue_version_revocations AFTER DELETE ON work_document_versions
    FOR EACH ROW EXECUTE FUNCTION dory_queue_version_revocations();
