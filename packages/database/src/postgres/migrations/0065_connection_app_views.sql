CREATE TABLE connection_app_views (
    id text PRIMARY KEY,
    organization_id text NOT NULL,
    connection_id text NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    name text NOT NULL,
    config jsonb NOT NULL,
    version integer NOT NULL,
    created_by text NOT NULL,
    CONSTRAINT connection_app_views_name UNIQUE(organization_id, connection_id, app_id, name)
);
--> statement-breakpoint
CREATE TABLE connection_app_view_states (
    organization_id text NOT NULL,
    connection_id text NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    app_id text NOT NULL,
    user_id text NOT NULL,
    view_id text NOT NULL,
    state jsonb NOT NULL,
    PRIMARY KEY(organization_id, connection_id, app_id, user_id, view_id)
);
