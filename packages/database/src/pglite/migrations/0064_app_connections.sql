CREATE TABLE app_directories (
    handle text PRIMARY KEY,
    label text NOT NULL,
    app_id text NOT NULL,
    organization_id text REFERENCES organizations(id) ON DELETE SET NULL,
    grant_id text NOT NULL,
    version integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE app_connections (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    app_name text NOT NULL,
    driver_id text NOT NULL,
    name text NOT NULL,
    environment text,
    handle text NOT NULL REFERENCES app_directories(handle),
    grant_id text NOT NULL,
    config_version integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX app_connections_org ON app_connections(organization_id);
--> statement-breakpoint
CREATE TABLE app_source_tag_assignments (
    tag_id text NOT NULL REFERENCES source_access_tags(id) ON DELETE CASCADE,
    connection_id text NOT NULL REFERENCES app_connections(id) ON DELETE CASCADE,
    PRIMARY KEY (tag_id, connection_id)
);
--> statement-breakpoint
CREATE TABLE app_view_states (
    connection_id text NOT NULL REFERENCES app_connections(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    view_id text NOT NULL,
    state jsonb NOT NULL,
    PRIMARY KEY (connection_id, user_id, view_id)
);
