CREATE TABLE "knowledge_notion_credentials" (
    "id" text PRIMARY KEY NOT NULL,
    "organization_id" text NOT NULL,
    "workspace_id" text NOT NULL,
    "workspace_name" text NOT NULL,
    "token_encrypted" text NOT NULL,
    "status" text DEFAULT 'active' NOT NULL,
    "version" integer DEFAULT 1 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_knowledge_notion_credentials_org_workspace" ON "knowledge_notion_credentials" ("organization_id", "workspace_id");
--> statement-breakpoint
ALTER TABLE "knowledge_connectors" ADD COLUMN "notion_credential_id" text REFERENCES "knowledge_notion_credentials"("id");
--> statement-breakpoint
ALTER TABLE "knowledge_connectors" ADD COLUMN "notion_page_ids" jsonb DEFAULT '[]' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_knowledge_connectors_model_notion" ON "knowledge_connectors" ("knowledge_model_id", "notion_credential_id");
