CREATE TABLE IF NOT EXISTS user_extensions (
    id text PRIMARY KEY,
    user_id text NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    value text NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_extensions_name_check CHECK (length(trim(name)) BETWEEN 1 AND 100),
    CONSTRAINT user_extensions_description_check CHECK (length(description) <= 300),
    CONSTRAINT user_extensions_value_check CHECK ((kind = 'skill' AND octet_length(value) BETWEEN 1 AND 16384) OR (kind = 'mcp' AND octet_length(value) BETWEEN 1 AND 2048))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS user_extensions_owner_kind ON user_extensions(user_id, kind, created_at, id);
