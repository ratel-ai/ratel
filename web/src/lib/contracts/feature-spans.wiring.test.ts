import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { resolveAgentsPageContext } from "@/app/(console)/project/[projectId]/agents/context";
import { resolveMcpPageContext } from "@/app/(console)/project/[projectId]/mcp/context";
import type { Organization } from "@/lib/platform/organizations";
import type { Project } from "@/lib/platform/projects/schema";

// The core's feature spans where each feature is wired in, read back from an in-memory exporter.
// The provider is global, so these cases have their own file (one process).

const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
  new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
);

beforeEach(() => exporter.reset());

// Only the feature spans: the timing spans (`flag.enabled` and the like, tracer `ratel/perf`) end
// in the same exporter, and are not what these cases are about.
const featureSpans = () =>
  exporter.getFinishedSpans().filter((span) => span.name.startsWith("feature."));

const PROJECT = { id: "p1", organizationId: "org-1" } as Project;
const ORGANIZATION = { id: "org-1", slug: "acme" } as Organization;
const pageDeps = () => ({
  getSessionContext: async () => ({ user: { id: "u1", externalId: "user_1" } }),
  getProjectScope: async () => ({ project: PROJECT, organization: ORGANIZATION, role: "member" }),
});

const spans = () =>
  featureSpans().map((span) => ({
    name: span.name,
    project: span.attributes["project.id"],
    status: span.status.code,
  }));

test("the Agents and MCP servers pages each resolve their context in a feature.agents_pages span", async () => {
  await resolveAgentsPageContext("p1", {}, pageDeps());
  await resolveMcpPageContext("p1", {}, pageDeps());
  assert.deepEqual(spans(), [
    {
      name: "feature.agents_pages.agents.resolve_context",
      project: "p1",
      status: SpanStatusCode.UNSET,
    },
    {
      name: "feature.agents_pages.mcp_servers.resolve_context",
      project: "p1",
      status: SpanStatusCode.UNSET,
    },
  ]);
});

test("signed out, the page's redirect is its outcome, not an error", async () => {
  await assert.rejects(
    resolveAgentsPageContext("p1", {}, { ...pageDeps(), getSessionContext: async () => null }),
  );
  const [span] = featureSpans();
  assert.equal(span?.status.code, SpanStatusCode.UNSET);
  assert.match(String(span?.attributes["feature.outcome"]), /NEXT_REDIRECT/);
});
