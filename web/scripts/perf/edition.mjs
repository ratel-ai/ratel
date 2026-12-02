// Which edition perf:compare measures, and which ratel-platform (ee/src) ref goes with each ref
// of this repository.

/** The ratel-platform ref given with `--ee-ref`: once for both refs, or twice (base, then head). */
export function givenEeRefs(given = []) {
  if (given.length > 2) throw new Error("--ee-ref is given once (both refs) or twice (base, head)");
  return given.length === 2 ? [given[0], given[1]] : [given[0], given[0]];
}

/**
 * The branch name a ref of this repository stands for, to look for the same name in
 * ratel-platform: `HEAD` is the checked-out branch, a remote branch loses its remote, and a
 * commit names no branch.
 */
export function branchName(ref, currentBranch) {
  if (ref === "HEAD") return currentBranch || null;
  if (/^[0-9a-f]{7,40}$/i.test(ref) || /[~^@]/.test(ref)) return null;
  return ref.replace(/^refs\/heads\//, "").replace(/^(refs\/remotes\/)?origin\//, "");
}

/**
 * The ratel-platform ref to build with a ref of this repository: the one given, else the branch
 * of the same name (local, then origin's), else main. `exists` says whether ratel-platform has a
 * ref of that name.
 */
export function eeRefFor(ref, { given, currentBranch, exists }) {
  if (given) return given;
  const branch = branchName(ref, currentBranch);
  const candidates = branch ? [branch, `origin/${branch}`] : [];
  candidates.push("main", "origin/main");
  const found = candidates.find((candidate) => exists(candidate));
  if (!found) throw new Error("ratel-platform has no main branch: give --ee-ref");
  return found;
}

/**
 * The project and dashboard perf:seed made for a composition (`.perf/seed.json`): Cloud's live
 * under `cloud`, the open-source edition's at the top. PERF_PROJECT_ID and PERF_DASHBOARD_ID win.
 */
export function seededTarget(seed, composition, env = {}) {
  const seeded = (composition === "cloud" ? seed.cloud : seed) ?? {};
  const projectId = env.PERF_PROJECT_ID ?? seeded.projectId;
  const dashboardId = env.PERF_DASHBOARD_ID ?? seeded.dashboardId;
  if (!projectId || !dashboardId)
    throw new Error(
      `no ${composition === "cloud" ? "Cloud " : ""}project to measure: run pnpm perf:seed${composition === "cloud" ? " --cloud" : ""}, or set PERF_PROJECT_ID and PERF_DASHBOARD_ID`,
    );
  return { projectId, dashboardId };
}
