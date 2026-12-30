DO $migration$
BEGIN
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'report_shares'::regclass AND attname = 'password_hash' AND NOT attisdropped) THEN
        RETURN;
    END IF;

ALTER TABLE report_shares ADD COLUMN password_hash text,
    ADD COLUMN attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN attempt_window timestamptz,
    DROP CONSTRAINT report_shares_target,
    ADD CONSTRAINT report_shares_password CHECK (kind='link' OR password_hash IS NULL),
    ADD CONSTRAINT report_shares_target CHECK (
        (kind='member' AND member_id IS NOT NULL AND origin IS NULL)
        OR (kind IN ('organization','link') AND member_id IS NULL AND origin IS NULL)
        OR (kind='embed' AND member_id IS NULL AND origin IS NOT NULL)
    );
CREATE OR REPLACE FUNCTION dory_revoke_report_shares() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE report_shares SET revoked_at = now(), html = '', password_hash = NULL WHERE document_id = OLD.id AND revoked_at IS NULL;
    RETURN NEW;
END $$;
END
$migration$;
