ALTER TABLE "knowledge_connectors" ADD COLUMN "sync_selection" jsonb;
--> statement-breakpoint
ALTER TABLE "knowledge_connectors" ADD COLUMN "drive_authorized_by" text;
--> statement-breakpoint
UPDATE "knowledge_connectors" SET "drive_authorized_by" = "created_by" WHERE "provider" = 'drive' AND "config_revision" = 0;
--> statement-breakpoint
DROP INDEX "uidx_knowledge_connectors_model_repo_path";
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_knowledge_connectors_model_repo_path" ON "knowledge_connectors" ("knowledge_model_id", "provider", "repository_id", "root_path") WHERE "sync_selection" IS NULL;
