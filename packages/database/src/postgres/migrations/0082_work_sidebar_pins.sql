ALTER TABLE work_projects ADD COLUMN pinned_at timestamptz;
--> statement-breakpoint
ALTER TABLE chat_sessions ADD COLUMN pinned_at timestamptz;
