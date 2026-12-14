-- During the rollout, a container of the release before still writes project grants: this
-- trigger copies each one to the organization the same way. It comes before the copy below, so a
-- grant written meanwhile is in the copy or goes through the trigger. Drop the trigger and the
-- function with the legacy table.
CREATE OR REPLACE FUNCTION copy_project_github_installation() RETURNS trigger AS $$
BEGIN
	INSERT INTO organization_github_installations
		(organization_id, installation_id, account, repository_ids, push_repository_ids, granted_by)
	SELECT p.organization_id, NEW.installation_id, NEW.account,
		ARRAY(SELECT DISTINCT r FROM unnest(NEW.repository_ids) r ORDER BY r),
		CASE WHEN NEW.push_access
			THEN ARRAY(SELECT DISTINCT r FROM unnest(NEW.repository_ids) r ORDER BY r)
			ELSE '{}'::bigint[] END,
		NEW.granted_by
	FROM projects p WHERE p.id = NEW.project_id
	ON CONFLICT (organization_id, installation_id) DO UPDATE SET
		account = excluded.account,
		repository_ids = ARRAY(
			SELECT DISTINCT r
			FROM unnest(organization_github_installations.repository_ids || excluded.repository_ids) r
			ORDER BY r
		),
		push_repository_ids = ARRAY(
			SELECT DISTINCT r
			FROM unnest(organization_github_installations.push_repository_ids || excluded.push_repository_ids) r
			ORDER BY r
		),
		granted_by = excluded.granted_by;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS project_github_installations_copy ON project_github_installations;
--> statement-breakpoint
CREATE TRIGGER project_github_installations_copy
	AFTER INSERT OR UPDATE ON project_github_installations
	FOR EACH ROW EXECUTE FUNCTION copy_project_github_installation();
--> statement-breakpoint
-- The GitHub connection moves from the project to the organization: each project's grant of an
-- installation becomes (or joins) its organization's grant. Idempotent: a second run unions the
-- same ids again. Push access stays per repository: only a repository of a grant made with the
-- push check (push_access) is a push repository, so a grant from before that check never gains
-- push access. The newest grant names the account and the person.
WITH grants AS (
	SELECT p.organization_id, g.installation_id, g.account, g.repository_ids, g.push_access,
		g.granted_by, g.granted_at
	FROM project_github_installations g
	JOIN projects p ON p.id = g.project_id
)
INSERT INTO organization_github_installations
	(organization_id, installation_id, account, repository_ids, push_repository_ids, granted_by, granted_at)
SELECT
	g.organization_id,
	g.installation_id,
	(array_agg(g.account ORDER BY g.granted_at DESC))[1],
	ARRAY(
		SELECT DISTINCT r FROM grants o, unnest(o.repository_ids) r
		WHERE o.organization_id = g.organization_id AND o.installation_id = g.installation_id
		ORDER BY r
	),
	ARRAY(
		SELECT DISTINCT r FROM grants o, unnest(o.repository_ids) r
		WHERE o.organization_id = g.organization_id AND o.installation_id = g.installation_id
			AND o.push_access
		ORDER BY r
	),
	(array_agg(g.granted_by ORDER BY g.granted_at DESC))[1],
	min(g.granted_at)
FROM grants g
GROUP BY g.organization_id, g.installation_id
ON CONFLICT (organization_id, installation_id) DO UPDATE SET
	repository_ids = ARRAY(
		SELECT DISTINCT r
		FROM unnest(organization_github_installations.repository_ids || excluded.repository_ids) r
		ORDER BY r
	),
	push_repository_ids = ARRAY(
		SELECT DISTINCT r
		FROM unnest(organization_github_installations.push_repository_ids || excluded.push_repository_ids) r
		ORDER BY r
	);
