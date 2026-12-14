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
