CREATE TABLE report_service_accounts (
 id text PRIMARY KEY, organization_id text NOT NULL, name text NOT NULL,
 document_id text NOT NULL REFERENCES work_documents(id) ON DELETE CASCADE, revision integer NOT NULL,
 bindings jsonb NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), disabled_at timestamptz, disabled_by text
);
--> statement-breakpoint
CREATE TABLE report_jobs (
 id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL,
 document_id text NOT NULL REFERENCES work_documents(id) ON DELETE CASCADE, name text NOT NULL,
 service_id text REFERENCES report_service_accounts(id) ON DELETE CASCADE,
 plan jsonb NOT NULL, cadence jsonb NOT NULL, state text NOT NULL DEFAULT 'active', next_at timestamptz NOT NULL,
 last_success timestamptz, last_batch text, run_now timestamptz, lease_until timestamptz, lease_token text, reason text,
 changed_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX report_jobs_due ON report_jobs(state,next_at);
--> statement-breakpoint
CREATE INDEX report_jobs_owner ON report_jobs(organization_id,user_id);
--> statement-breakpoint
CREATE TABLE report_job_runs (
 id text PRIMARY KEY, job_id text NOT NULL REFERENCES report_jobs(id) ON DELETE CASCADE, scheduled_at timestamptz NOT NULL,
 actor_id text NOT NULL, changed_by text NOT NULL, state text NOT NULL, reason text,
 started_at timestamptz NOT NULL, finished_at timestamptz, read_at timestamptz, batch_id text, revision integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX report_job_occurrence ON report_job_runs(job_id,scheduled_at);
--> statement-breakpoint
CREATE TABLE report_batches (
 id text PRIMARY KEY, organization_id text NOT NULL, document_id text NOT NULL REFERENCES work_documents(id) ON DELETE CASCADE,
 revision integer NOT NULL, content jsonb NOT NULL, captured_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX report_batches_latest ON report_batches(document_id,revision,captured_at);
