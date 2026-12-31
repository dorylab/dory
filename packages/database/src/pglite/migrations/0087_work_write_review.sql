ALTER TABLE "work_write_sessions" ADD COLUMN "approval_only_request_id" text;
--> statement-breakpoint
ALTER TABLE "work_write_batches"
    ADD COLUMN "approval_only" boolean DEFAULT false NOT NULL,
    ADD COLUMN "rejected_summary" jsonb;
--> statement-breakpoint
ALTER TABLE "work_action_approvals" ADD COLUMN "approval_only" boolean DEFAULT false NOT NULL;
