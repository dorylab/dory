ALTER TABLE app_backend_grants ADD COLUMN grant_id uuid NOT NULL DEFAULT gen_random_uuid();
