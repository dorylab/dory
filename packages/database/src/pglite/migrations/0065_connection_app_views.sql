CREATE TABLE connection_app_views (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    connection_id text NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    name text NOT NULL,
    config jsonb NOT NULL,
    version integer NOT NULL,
    created_by text REFERENCES "user"(id) ON DELETE SET NULL,
    CONSTRAINT connection_app_views_name UNIQUE(organization_id, connection_id, app_id, name)
);
--> statement-breakpoint
CREATE TABLE connection_app_view_states (
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    connection_id text NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    view_id text NOT NULL,
    state jsonb NOT NULL,
    PRIMARY KEY(organization_id, connection_id, app_id, user_id, view_id)
);
