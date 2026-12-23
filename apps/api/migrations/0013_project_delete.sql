-- Permanent project deletion (uploaded projects only; the built-in HG-001 is refused by the API).
-- Frozen versions stay immutable: UPDATEs are always refused, and a DELETE is allowed only inside a transaction
-- that set hydrogrid.project_delete = 'on' (SET LOCAL), which only the project-delete service does.
CREATE OR REPLACE FUNCTION project_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('hydrogrid.project_delete', true) = 'on'
       AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.project_id = OLD.project_id AND p.builtin) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'project versions are immutable';
  END IF;
  IF NEW.bundle IS DISTINCT FROM OLD.bundle OR NEW.normalized_sha256 <> OLD.normalized_sha256 OR NEW.approvals <> OLD.approvals
     OR NEW.version_number <> OLD.version_number OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'project versions are immutable';
  END IF;
  RETURN NEW;
END $$;
