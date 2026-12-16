CREATE TABLE guest_ai_credentials (
    token_hash text PRIMARY KEY,
    installation text NOT NULL,
    network text NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
--> statement-breakpoint
CREATE INDEX guest_ai_credentials_installation ON guest_ai_credentials (installation, created_at);
--> statement-breakpoint
CREATE INDEX guest_ai_credentials_network ON guest_ai_credentials (network, created_at);
--> statement-breakpoint
CREATE INDEX guest_ai_credentials_expiry ON guest_ai_credentials (expires_at);
--> statement-breakpoint
CREATE TABLE guest_ai_requests (
    request_hash text PRIMARY KEY,
    subject text NOT NULL,
    installation text NOT NULL,
    network text NOT NULL,
    created_at timestamptz NOT NULL,
    input_tokens integer NOT NULL,
    output_tokens integer NOT NULL,
    settled_at timestamptz
);
--> statement-breakpoint
CREATE INDEX guest_ai_requests_installation ON guest_ai_requests (installation, created_at);
--> statement-breakpoint
CREATE INDEX guest_ai_requests_network ON guest_ai_requests (network, created_at);
--> statement-breakpoint
CREATE INDEX guest_ai_requests_subject ON guest_ai_requests (subject, created_at);
--> statement-breakpoint
CREATE INDEX guest_ai_requests_created ON guest_ai_requests (created_at);
