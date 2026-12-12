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
 * of the same name (local, which may hold work not pushed yet, then origin's), else main (origin's,
 * as a local main is often behind, then the local one). `exists` says whether ratel-platform has
 * a ref of that name.
 */
export function eeRefFor(ref, { given, currentBranch, exists }) {
  if (given) return given;
  const branch = branchName(ref, currentBranch);
  const candidates = branch ? [branch, `origin/${branch}`] : [];
  candidates.push("origin/main", "main");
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

/** The editions the recorded baseline has a section for, in the document's order. */
export const EDITIONS = [
  { composition: "cloud", title: "Cloud edition" },
  { composition: "oss", title: "Open-source edition" },
];

/**
 * The baseline document with one edition's section replaced, the other edition's kept as it is:
 * each section sits between `<!-- perf:baseline <composition> -->` and
 * `<!-- /perf:baseline <composition> -->`, under its `##` title. What follows the last section
 * (the staging runs, written by hand) is kept after it.
 */
export function withEditionSection(document, composition, body, { header }) {
  const tail = trailerOf(document ?? "");
  const sections = new Map(
    EDITIONS.map((edition) => [
      edition.composition,
      sectionOf(document ?? "", edition.composition),
    ]),
  );
  sections.set(composition, body.trim());
  return [
    header.trim(),
    ...EDITIONS.filter((edition) => sections.get(edition.composition)).map(
      ({ composition: name, title }) =>
        `## ${title}\n\n<!-- perf:baseline ${name} -->\n\n${sections.get(name)}\n\n<!-- /perf:baseline ${name} -->`,
    ),
    ...(tail ? [tail] : []),
  ]
    .join("\n\n")
    .concat("\n");
}

/** The text after the last edition's closing marker, trimmed; "" when there is none. */
function trailerOf(document) {
  const ends = EDITIONS.map(({ composition }) => {
    const end = `<!-- /perf:baseline ${composition} -->`;
    const at = document.indexOf(end);
    return at === -1 ? -1 : at + end.length;
  });
  const last = Math.max(...ends);
  return last === -1 ? "" : document.slice(last).trim();
}

function sectionOf(document, composition) {
  const start = `<!-- perf:baseline ${composition} -->`;
  const end = `<!-- /perf:baseline ${composition} -->`;
  const from = document.indexOf(start);
  const to = document.indexOf(end);
  if (from === -1 || to < from) return null;
  return document.slice(from + start.length, to).trim();
}
