ALTER TABLE knowledge_drive_authorizations ADD COLUMN browser_id text;
--> statement-breakpoint
CREATE TABLE knowledge_drive_grants (
    organization_id text NOT NULL,
    user_id text NOT NULL,
    browser_id text NOT NULL,
    refresh_token_encrypted text NOT NULL,
    PRIMARY KEY (organization_id, user_id, browser_id)
);
