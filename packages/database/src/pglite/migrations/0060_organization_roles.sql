CREATE TABLE "organization_roles" (
    "id" text PRIMARY KEY,
    "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "role" text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_-]{0,63}$' AND role NOT IN ('owner','admin','member','viewer')),
    "permission" text NOT NULL,
    "created_at" timestamptz DEFAULT now() NOT NULL,
    "updated_at" timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX "organization_roles_org_key" ON "organization_roles" ("organization_id", "role");
--> statement-breakpoint
CREATE FUNCTION dory_check_owner_membership() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE org_id text; owner_id text;
BEGIN
    org_id := COALESCE(NEW.organization_id, OLD.organization_id);
    SELECT owner_user_id INTO owner_id FROM organizations WHERE id = org_id FOR UPDATE;
    IF FOUND AND (NOT EXISTS (SELECT 1 FROM members WHERE organization_id = org_id AND user_id = owner_id AND role = 'owner' AND COALESCE(status,'active') = 'active')
        OR EXISTS (SELECT 1 FROM members WHERE organization_id = org_id AND role = 'owner' AND user_id <> owner_id)) THEN
        RAISE EXCEPTION 'Organization % must have one active owner matching owner_user_id', org_id;
    END IF;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER dory_owner_update AFTER UPDATE OR DELETE ON members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.role = 'owner') EXECUTE FUNCTION dory_check_owner_membership();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER dory_owner_insert AFTER INSERT OR UPDATE ON members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.role = 'owner') EXECUTE FUNCTION dory_check_owner_membership();
--> statement-breakpoint
CREATE FUNCTION dory_check_assigned_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.role IN ('admin','member','viewer') OR (TG_TABLE_NAME = 'members' AND NEW.role = 'owner') THEN RETURN NEW; END IF;
    PERFORM id FROM organization_roles WHERE organization_id = NEW.organization_id AND role = NEW.role FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown or reserved organization role'; END IF;
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER dory_member_role BEFORE INSERT OR UPDATE OF role ON members FOR EACH ROW EXECUTE FUNCTION dory_check_assigned_role();
--> statement-breakpoint
CREATE TRIGGER dory_invitation_role BEFORE INSERT OR UPDATE OF role ON invitation FOR EACH ROW EXECUTE FUNCTION dory_check_assigned_role();
--> statement-breakpoint
CREATE FUNCTION dory_check_role_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM organizations WHERE id = OLD.organization_id) AND (
        EXISTS (SELECT 1 FROM members WHERE organization_id = OLD.organization_id AND role = OLD.role)
        OR EXISTS (SELECT 1 FROM invitation WHERE organization_id = OLD.organization_id AND role = OLD.role AND status = 'pending' AND expires_at > now()))
    THEN RAISE EXCEPTION 'Reassign members and cancel pending invitations before deleting this role'; END IF;
    RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER dory_role_usage BEFORE DELETE ON organization_roles FOR EACH ROW EXECUTE FUNCTION dory_check_role_usage();
--> statement-breakpoint
ALTER TABLE knowledge_connector_sync_jobs ADD COLUMN requested_by text;
