import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShellNav, ShellSession } from "@/lib/console/shell-view";
import { railShape, shellRail, shellScope } from "@/lib/console/shell-view";
import {
  parseSidebarCollapsedCookie,
  SIDEBAR_COLLAPSED_COOKIE,
  serializeSidebarCollapsedCookie,
} from "@/lib/console/sidebar-cookie";

const NAV: ShellNav = { editionNav: [], organizationNav: [], projectNav: [] };

const SESSION: ShellSession = {
  organizationName: "Acme",
  organizationSlug: "acme",
  organizations: [
    { id: "o1", name: "Acme", slug: "acme", role: "admin" },
    { id: "o2", name: "Beta", slug: "beta", role: "member" },
  ],
  projects: [
    { id: "p1", name: "Bot", organizationId: "o1", slug: "bot", isDemo: false },
    { id: "p2", name: "Other", organizationId: "o2", slug: "other", isDemo: false },
  ],
  account: { id: "u1", name: "Ada", email: null, imageUrl: null },
  theme: "dark",
};

test("the shell's scope is the open project's organization and its projects", () => {
  const scope = shellScope(SESSION, "/project/p2/traces");
  assert.equal(scope.project?.id, "p2");
  assert.equal(scope.organizationSlug, "beta");
  assert.equal(scope.organizationName, "Beta");
  assert.deepEqual(
    scope.projects.map(({ id }) => id),
    ["p2"],
  );
});

test("outside a project the scope is the session's organization, with no project", () => {
  const scope = shellScope(SESSION, "/org/acme/settings");
  assert.equal(scope.project, undefined);
  assert.equal(scope.organizationSlug, "acme");
});

test("the rail turns on what the organization's switches turn on", () => {
  const scope = shellScope(SESSION, "/project/p1");
  const off = shellRail(scope, { hiddenOrganizationNav: {} }, NAV, "/project/p1");
  const on = shellRail(
    scope,
    { hiddenOrganizationNav: {}, evalsOrganizations: ["o1"] },
    NAV,
    "/project/p1",
  );
  const ids = (rail: typeof on) => rail.items.map(({ id }) => id);
  assert.ok(!ids(off).includes("evals") && ids(on).includes("evals"), "Evals");
  assert.ok(ids(off).includes("agent") && ids(on).includes("agent"), "Agent");
  assert.equal(on.activeId, "overview");
  // Another organization's switch is not this one's.
  const other = shellRail(
    scope,
    { hiddenOrganizationNav: {}, evalsOrganizations: ["o2"] },
    NAV,
    "/project/p1",
  );
  assert.ok(!ids(other).includes("evals"));
});

test("with clientCache on, the rail prefetches the content of Catalog and Settings, and only those", () => {
  const scope = shellScope(SESSION, "/project/p1");
  const prefetched = (rail: ReturnType<typeof shellRail>) =>
    rail.items
      .flatMap((item) => [item, ...(item.children ?? [])])
      .filter((item) => item.prefetchContent)
      .map(({ id }) => id);
  const off = shellRail(scope, { hiddenOrganizationNav: {} }, NAV, "/project/p1");
  assert.deepEqual(prefetched(off), []);
  const on = shellRail(
    scope,
    { hiddenOrganizationNav: {}, clientCacheOrganizations: ["o1"] },
    NAV,
    "/project/p1",
  );
  assert.deepEqual(prefetched(on), [
    "catalog",
    "catalog-prompts",
    "catalog-tools",
    "catalog-models",
    "settings",
  ]);
  const other = shellRail(
    scope,
    { hiddenOrganizationNav: {}, clientCacheOrganizations: ["o2"] },
    NAV,
    "/project/p1",
  );
  assert.deepEqual(prefetched(other), []);
});

test("the rail's shape before the switches: the project's sections, their labels and rows", () => {
  const shape = railShape(NAV, "/project/p1/traces");
  const switched = shellRail(
    shellScope(SESSION, "/project/p1"),
    { hiddenOrganizationNav: {} },
    NAV,
    "/project/p1",
  );
  // With every switch off, the shape is the rail itself.
  assert.deepEqual(
    shape.list.map(({ id }) => id),
    switched.items.filter(({ section }) => section !== "footer").map(({ id }) => id),
  );
  assert.ok(shape.list.some(({ sectionLabel }) => sectionLabel === "Investigate"));
  assert.ok(shape.footer.length > 0, "the footer's own items (MCP)");
  // An organization page draws the organization's rail.
  assert.ok(railShape(NAV, "/org/acme").list.every(({ href }) => !href.startsWith("/project/")));
});

test("sidebar cookie collapses only for the explicit persisted value", () => {
  assert.deepEqual(
    [
      parseSidebarCollapsedCookie("1"),
      parseSidebarCollapsedCookie("0"),
      parseSidebarCollapsedCookie("true"),
      parseSidebarCollapsedCookie(undefined),
    ],
    [true, false, false, false],
  );
});

test("sidebar cookie serialization is durable and site-scoped", () => {
  assert.equal(
    serializeSidebarCollapsedCookie(true),
    `${SIDEBAR_COLLAPSED_COOKIE}=1; Path=/; Max-Age=31536000; SameSite=Lax`,
  );
  assert.equal(
    serializeSidebarCollapsedCookie(false),
    `${SIDEBAR_COLLAPSED_COOKIE}=0; Path=/; Max-Age=31536000; SameSite=Lax`,
  );
});
