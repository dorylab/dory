CREATE OR REPLACE FUNCTION dory_check_assigned_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.role IN ('admin','member','dataAnalyst','viewer') OR (TG_TABLE_NAME = 'members' AND NEW.role = 'owner') THEN RETURN NEW; END IF;
    PERFORM id FROM organization_roles WHERE organization_id = NEW.organization_id AND role = NEW.role FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown or reserved organization role'; END IF;
    RETURN NEW;
END $$;
