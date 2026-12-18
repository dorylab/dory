-- app_directories holds resource grants. Remote handles have a disjoint namespace.
CREATE TABLE app_remote_sources (
    handle text PRIMARY KEY REFERENCES app_directories(handle) ON DELETE CASCADE,
    credential text NOT NULL,
    CHECK (handle LIKE 'remote:%')
);
