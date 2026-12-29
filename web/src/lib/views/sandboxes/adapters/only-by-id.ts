import { sql } from "drizzle-orm";
import { sandboxVersions } from "../schema";

/**
 * True for a version that a run by name never takes (`domain/by-name.ts`): its origin is a pull
 * request, or a branch that is not the default one. The origin is the one that `toVersion` reads:
 * the columns of the version, else the build that made it. The default branch is the one of the
 * linked repository that has the commit. With no such link Ratel does not know it, so the branch
 * alone never excludes a version. The tables belong to `repositories`, so they are named here, not
 * imported.
 */
export const ONLY_BY_ID = sql<boolean>`coalesce((
  select o.pull_request is not null or (o.branch is not null and coalesce((
    select not bool_or(l.default_branch = o.branch)
    from project_repositories l
    join repository_commits c on c.project_id = l.project_id
      and c.repository_id = l.repository_id and c.sha = o.sha
    where l.project_id = ${sandboxVersions.projectId}
  ), false))
  from (
    select ${sandboxVersions.gitBranch} as branch, ${sandboxVersions.gitPullRequest} as pull_request,
      ${sandboxVersions.gitCommit} as sha, 0 as place, null::timestamptz as made_at
    where ${sandboxVersions.gitBranch} is not null or ${sandboxVersions.gitPullRequest} is not null
    union all
    select b.branch, b.pull_request, b.commit_sha, 1, b.created_at
    from sandbox_builds b
    where b.sandbox_version_id = ${sandboxVersions.id}
      and b.project_id = ${sandboxVersions.projectId}
  ) o
  order by o.place, o.made_at desc
  limit 1
), false)`;
