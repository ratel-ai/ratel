import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAPTURE_DIFF_LINES } from "@/components/console/health/capture-nudge-model";
import { buildQuickstartSet } from "@/lib/console/onboarding/quickstart";
import { sectionJobKinds } from "@/lib/views/freshness/sections";

/**
 * What a page renders or a route calls, where the platform split audit (2026-11-09, against
 * Ratel at 2848c52c) found this edition not doing what upstream does and no unit test can
 * run the page: it needs a database and a session. One fact per place, read off the source.
 *
 * A source check, so it is a net, not a proof: it fails when the wiring is taken out, not when
 * the wired thing stops working. That part has its own tests. The two cases that can call the
 * code (the Tasks page's freshness, the capture nudge) do.
 */

const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const source = (path: string): string => readFileSync(join(APP_ROOT, path), "utf8");

/** Every `register.ts` under `lib`: the job handlers and drain steps, one registration per module. */
function registrations(dir = join(APP_ROOT, "lib")): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : registrations(full);
    return name === "register.ts" ? [readFileSync(full, "utf8")] : [];
  });
}

test("the Tasks page's freshness waits on the task scores, a job this edition runs", () => {
  assert.ok(sectionJobKinds("tasks").includes("score_tasks"));
});

test("the sidebar renders the analysis freshness line inside a project", () => {
  assert.match(source("components/console/shell/Sidebar.tsx"), /<AnalysisFreshness\b/);
});

test("project home decides whether to offer the guided tour", () => {
  assert.match(source("app/(console)/project/[projectId]/page.tsx"), /\bofferTour=/);
});

test("Settings › API keys renders the quickstart under the key list", () => {
  assert.match(source("components/console/settings/ApiKeysSettings.tsx"), /<SdkQuickstart\b/);
});

test('a turn page offers "run to test" behind the eval gate', () => {
  const page = source("app/(console)/project/[projectId]/traces/turns/[turnId]/page.tsx");
  assert.match(page, /<RunToTest\b/);
  assert.match(page, /\bevalGateEnabledFor\(/);
});

test("the trace span inspector is given the SDK events page to link to", () => {
  // The trace page reads its props through the loader get_trace's MCP view shares (MCP Apps).
  const loader = source("lib/views/traces/trace-view-props.ts");
  const root = loader.match(/runtimeEventsRoot:\s*([^,]*)/)?.[1]?.trim();
  assert.ok(root !== undefined && root !== "null", "runtimeEventsRoot is a path, not null");
  assert.match(root, /runtime-events/);
  // Upstream's switch for it is a constant that is always on.
  assert.match(loader, /const runtimeEventsEnabled = true;/);
});

test("Settings › Developer builds each SDK event's trace link", () => {
  const settings = source("components/console/settings/DeveloperSettings.tsx");
  assert.match(settings, /toSdkEventView\(/);
  assert.doesNotMatch(settings, /traceHref:\s*null/);
});

test("a project page asks for the last-project cookie when it names another project", () => {
  const layout = source("app/(console)/project/[projectId]/layout.tsx");
  assert.match(layout, /lastProjectDiffers\([^)]*\)\s*\?\s*<RememberProject\b/);
});

test("the project layout returns its page when no database is configured", () => {
  assert.match(
    source("app/(console)/project/[projectId]/layout.tsx"),
    /if \(!\(await dbConfigured\(\)\)\) return children/,
  );
});

test("project home and onboarding build the ingest address with the same function", () => {
  const text =
    source("components/console/home/focused/FocusedOverviewPage.tsx") +
    source("app/onboarding/page.tsx");
  const builders = new Set(
    [...text.matchAll(/\b(\w+)\(\s*"\/(?:v1\/)?traces"\s*\)/g)].map((match) => match[1]),
  );
  assert.deepEqual([...builders], ["apiUrl"]);
});

test("the capture nudge's unchanged lines are lines of the quickstart it is a diff against", () => {
  const quickstart = new Set(
    buildQuickstartSet({
      endpoint: "https://ratel.example.com/v1/traces",
      serviceName: "site-copilot",
      captureContent: true,
    }).typescript.code.split("\n"),
  );
  const context = CAPTURE_DIFF_LINES.filter((line) => !line.added && line.text.trim() !== "");
  assert.ok(context.length > 0, "the nudge still shows context lines");
  for (const line of context) assert.ok(quickstart.has(line.text), line.text);
});

test("the playground rank route and the traces routes resolve the project through findProjectScope", () => {
  for (const route of [
    "app/api/playground/rank/route.ts",
    "app/api/projects/[projectId]/traces/[traceId]/summary/route.ts",
    "app/api/projects/[projectId]/traces/sessions/route.ts",
    "app/api/projects/[projectId]/traces/summary/route.ts",
  ]) {
    assert.match(source(route), /\bfindProjectScope\(/, route);
  }
});

test("the Sessions list page checks the project scope itself, as its two routes do", () => {
  assert.match(
    source("components/console/traces-sessions/SessionListPage.tsx"),
    /\brequireProjectScope\(projectId\)/,
  );
});

test("the root layout reads the edition and the browser config per request, script first, with or without a provider", () => {
  const layout = source("app/layout.tsx");
  const root = layout.slice(layout.indexOf("async function RequestRoot"));
  assert.match(root, /^async function RequestRoot\(.*\) \{\n\s*await connection\(\);/);
  // Written beside the provider, never inside it: the open-source edition has none.
  assert.match(
    root,
    /<script dangerouslySetInnerHTML=\{\{ __html: appConfigScript\(\) \}\} \/>\s*<Provider>\{children\}<\/Provider>/,
  );
  assert.match(
    layout,
    /<body[^>]*>\s*<StaleBuildRecovery \/>\s*<RequestRoot>\{children\}<\/RequestRoot>/,
  );
  // The metadata waits for the request first: only then may it read the deployment's host
  // (`BASE_URL`, the edition's preview), and it never reads the request's headers or cookies.
  const metadata = layout.slice(layout.indexOf("generateMetadata"), layout.indexOf("RootLayout"));
  assert.match(metadata, /^generateMetadata\(\): Promise<Metadata> \{\n\s*await connection\(\);/);
  assert.doesNotMatch(metadata, /headers|cookies/);
});

test("a tab from an older deploy reloads: the root layout listens, the error boundaries recover", () => {
  // RC-526: lib/console/stale-build.ts has the logic and its tests; this checks it is mounted.
  assert.match(source("app/layout.tsx"), /<StaleBuildRecovery \/>/);
  for (const boundary of [
    "app/error.tsx",
    "app/global-error.tsx",
    "app/(console)/project/[projectId]/explore/error.tsx",
  ]) {
    assert.match(source(boundary), /useStaleBuildRecovery\(error\)/, boundary);
  }
});

test("root metadata sets a title template on the product name, a description and an icon", () => {
  // The layout builds it per request (`generateMetadata` awaits `connection()`) from `siteMetadata`.
  assert.match(source("app/layout.tsx"), /siteMetadata\(APP_NAME,/);
  const metadata = source("lib/platform/site-metadata.ts");
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder as it is written in the source file
  assert.equal(metadata.match(/template:\s*[`"']([^`"']*)[`"']/)?.[1], "%s · ${appName}");
  assert.match(metadata, /\bdescription:/);
  assert.match(metadata, /\bicons:/);
});

test("every job that works on one project runs in the project log context", () => {
  const kinds = new Set<string>();
  const wrapped =
    /\b([a-z_]+):\s*(?:\(job\)\s*=>\s*)?(?:inProjectLogContext|withProjectLogContext)\(/g;
  for (const text of registrations())
    for (const match of text.matchAll(wrapped)) kinds.add(match[1]);
  assert.deepEqual([...kinds].sort(), [
    "assign_topics",
    "cluster_intents",
    "draft_fix",
    "judge_session_issues",
    "label_workflows",
    "match_quality_run",
    "simulate_task_eval",
    "what_if_step",
  ]);
});

test("startup lends the edition the onboarding service with the other core services", () => {
  assert.match(source("instrumentation-node.ts"), /\bonboarding: createOnboardingService\(\)/);
});

test('the playground page is headed "Test a search", under Catalog', () => {
  // The page and its skeleton share the title and the Catalog crumb.
  const page = source("app/(console)/project/[projectId]/playground/page.tsx");
  assert.match(page, /title=\{PLAYGROUND_TITLE\}/);
  assert.match(page, /crumbs=\{catalogCrumbs\(project\.id\)\}/);
  const skeleton = source("components/console/playground/PlaygroundSkeleton.tsx");
  assert.match(skeleton, /export const PLAYGROUND_TITLE = "Test a search";/);
  assert.match(skeleton, /crumbs=\{catalogCrumbs\(\)\}/);
});

test("the shell hands the edition's overlays and palette actions to the frame, which mounts the overlays after the shortcuts dialog", () => {
  const shell = source("components/console/shell/ConsoleShell.tsx");
  assert.match(shell, /overlays: ConsoleOverlays \? <ConsoleOverlays \/> : null/);
  assert.match(shell, /commandActions: ui\?\.commandActions \?\? \[\]/);
  const frame = source("components/console/shell/AppFrame.tsx");
  assert.match(frame, /edition: statics\.commandActions/);
  // The floating agent may sit between them; the overlays still come after the shortcuts dialog,
  // then the toaster (docked on the agent where it shows).
  assert.match(
    frame,
    /<ShortcutsDialog [^\n]*\/>\s*(?:\{[\s\S]*?<FloatingAgent[^>]*\/>[\s\S]*?\}\s*)?\{statics\.overlays\}\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<ConsoleToaster[\s>]/,
  );
});

test("the shell decides agentsPages per organization and the rail reads it (RP-28)", () => {
  assert.match(
    source("components/console/shell/ConsoleShell.tsx"),
    /entityPagesOrganizationIds\(organizations\)/,
  );
  assert.match(
    source("lib/console/shell-view.ts"),
    /entityPagesOrganizations\?\.includes\(organization\.id\)[\s\S]*consoleNav\(\{[\s\S]*entityPages,/,
  );
});

test("the shell asks the edition's hidden nav in the same wait as the organization gates (RTL-862)", () => {
  const shell = source("components/console/shell/ConsoleShell.tsx");
  // A wait runs to the `]);` that ends its line: a read inside it may end in `[])` of its own.
  const waits = shell.match(/await Promise\.all\(\[[\s\S]*?\]\);$/gm) ?? [];
  const gates = waits.find((wait) => wait.includes("agentsOrganizationIds(organizations)"));
  assert.ok(gates, "the organization gates wait together");
  for (const read of [
    "entityPagesOrganizationIds(organizations)",
    "sandboxOrganizationIds(organizations)",
    "evalsOrganizationIds(organizations)",
    "hiddenNavByOrganization(ui?.hiddenOrganizationNav, organizations)",
  ]) {
    assert.ok(gates.includes(read), `${read} starts with the gates`);
  }
});

test("the shell decides sentimentAnalysis per organization and the rail reads it", () => {
  assert.match(
    source("components/console/shell/ConsoleShell.tsx"),
    /sentimentOrganizationIds\(organizations\)/,
  );
  assert.match(
    source("lib/console/shell-view.ts"),
    /sentimentOrganizations\?\.includes\(organization\.id\)[\s\S]*consoleNav\(\{[\s\S]*sentiment,/,
  );
});

test("with hallucinationDetection off the Hallucinations page is not found, before anything is read", () => {
  const text = source("app/(console)/project/[projectId]/health/hallucinations/page.tsx");
  const gate = text.search(
    /if \(!\(await hallucinationDetectionEnabled\(organization\)\)\) notFound\(\);/,
  );
  assert.ok(gate > 0, "the page checks the switch and is not found when it is off");
  assert.ok(gate < text.indexOf("loadOrFallback("), "the check comes before the page's read");
});

test("with hallucinationDetection off no turn marker or session bookmark is read", () => {
  // The turn page (Traces and the panels): markers only behind the switch; a failed check reads as off.
  assert.match(
    source("lib/views/traces/turn-view.ts"),
    /hallucinationDetectionEnabled\(organization\)\.catch\(\(\) => false\)[\s\S]*const hallucinations = hallucinationsOn\s*\?\s*await withStatementTimeout\(\(db\) => loadTurnMarkers\([\s\S]*?: \[\];/,
  );
  // Session replay: the bookmarks' findings only behind the switch.
  assert.match(
    source("app/(console)/(session-replay)/project/[projectId]/sessions/[sessionId]/page.tsx"),
    /const findings = \(await hallucinationDetectionEnabled\(organization\)\.catch\(\(\) => false\)\)\s*\?\s*await withStatementTimeout\(\(db\) => loadSessionFindings\([\s\S]*?: \[\];/,
  );
});

test("the shell decides hallucinationDetection per organization and the rail reads it", () => {
  assert.match(
    source("components/console/shell/ConsoleShell.tsx"),
    /hallucinationOrganizationIds\(organizations\)/,
  );
  assert.match(
    source("lib/console/shell-view.ts"),
    /hallucinationOrganizations\?\.includes\(organization\.id\)[\s\S]*consoleNav\(\{[\s\S]*hallucinations,/,
  );
});

test("Sentiment analysis and Root cause analysis's old address are not found unless sentimentPageScope gives a project", () => {
  // The decision itself is tested in `views/traces/sentiment/page-scope.test.ts`.
  for (const page of [
    "app/(console)/project/[projectId]/traces/sentiment/page.tsx",
    "app/(console)/project/[projectId]/health/root-causes/page.tsx",
  ]) {
    const text = source(page);
    assert.match(
      text,
      /const scope = await sentimentPageScope\(projectId\);\s*if \(!scope\) notFound\(\);/,
      page,
    );
    assert.doesNotMatch(
      text,
      /getProjectScope\(/,
      `${page} reads its project only through the check`,
    );
  }
});

test("Root cause analysis's old address opens the panel with the row it named", () => {
  assert.match(
    source("app/(console)/project/[projectId]/health/root-causes/page.tsx"),
    /rootCausesHref\([\s\S]*open: query\.open/,
  );
});

/** Every source file under `dir`, as paths relative to `base`. */
function sourcesUnder(dir: string, base: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => relative(base, join(dir, file)));
}

test("one console shell: only (console)/layout.tsx renders ConsoleLayout or ConsoleFrame (RTL-2072)", () => {
  // A route group that renders its own copy of the shell remounts it on every navigation in or
  // out of the group: the shell skeleton shows and the sidebar loses its scroll. Gated areas are
  // nested route groups under (console), whose layouts call notFound() when off. With the
  // edition linked, its routes (app/(ee)) and its modules (ee/src/src) are checked too.
  const allowed = new Set([
    join("app", "(console)", "layout.tsx"),
    // The shell's own module.
    join("components", "console", "shell", "ConsoleFrame.tsx"),
    // `/` redirects before any byte; it frames only its two terminal states (no database, no
    // session), from which no console navigation keeps a shell.
    join("app", "page.tsx"),
  ]);
  const importsShell =
    /import[^;]*\b(ConsoleFrame|ConsoleLayout)\b[^;]*;|from "@\/app\/\(console\)\/layout"/;
  const ee = join(APP_ROOT, "..", "..", "ee", "src", "src");
  const files = [
    ...sourcesUnder(join(APP_ROOT, "app"), APP_ROOT),
    ...sourcesUnder(join(APP_ROOT, "components"), APP_ROOT),
    ...(existsSync(ee) ? sourcesUnder(ee, APP_ROOT) : []),
  ];
  const offenders = files.filter(
    (file) => !allowed.has(file) && importsShell.test(readFileSync(join(APP_ROOT, file), "utf8")),
  );
  assert.deepEqual(offenders, []);
  for (const group of ["(evals)", "(sandbox)", "(repositories)"]) {
    assert.ok(
      !existsSync(join(APP_ROOT, "app", group)),
      `${group} is a top-level route group again`,
    );
  }
  for (const gate of ["(evals-gate)", "(sandbox-gate)", "(repositories-gate)"]) {
    const layout = source(join("app", "(console)", gate, "project", "[projectId]", "layout.tsx"));
    assert.match(layout, /\bnotFound\(\)/, gate);
  }
});
