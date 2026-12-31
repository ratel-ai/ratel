import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { personStepOf } from "@/lib/mcp/operations/person-steps";
import { codeMcpServers } from "../../repositories/code-mcp-servers/schema";
import { mcpServerPort } from "../eval-port";
import type { McpEvalDeps } from "../service";
import { saveProfile } from "../service";
import { addVersion, ORGANIZATION_ID, PERSON, PROJECT_ID, setup } from "./support";

/**
 * The step of a person that goes with each refusal of a run. It agrees with the message, it opens
 * the page of the server, and it is never the step of an agent sandbox (a push of an image).
 */
const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const link = (path: string) => `https://ratel.example.com${path}`;

type Case = {
  over?: Partial<McpEvalDeps>;
  profile?: Record<string, unknown>;
  image?: boolean;
  asked?: string;
  server?: Record<string, unknown>;
};

async function refusalOf({ over, profile, image = true, asked, server }: Case) {
  const { db, deps, serverId } = await setup(over);
  if (image) await addVersion(db, serverId);
  if (profile) await saveProfile(PROJECT_ID, serverId, PERSON, profile, deps);
  if (server) await db.update(codeMcpServers).set(server).where(eq(codeMcpServers.id, serverId));
  const answer = await mcpServerPort(() => deps).runtime(
    SUBJECT,
    { kind: "mcp_call", serverId },
    asked,
  );
  assert.ok(!answer.ok);
  const step = personStepOf(answer, PROJECT_ID, link);
  if (step) assert.equal(step.consoleUrl, link(`/project/${PROJECT_ID}/evals/servers/${serverId}`));
  return { message: answer.message, step: step?.personStep ?? null };
}

const lost = async () => Promise.reject(new Error("ETIMEOUT"));
const none = async () => [];
const OPERATOR = /^An operator changes the settings of the deployment\.$/;
const hosts = (...names: string[]) => ({ profile: { hosts: names } });

test("a refusal that only a person can lift names the step on the page of the server", async () => {
  const cases: Array<[Case, RegExp]> = [
    [
      hosts("api.prod.example"),
      /^A person takes api\.prod\.example off the hosts of the eval profile, or permits it, in the Network section/,
    ],
    [
      hosts("alias.example.com"),
      /^A person takes alias\.example\.com off the hosts of the eval profile, or adds api\.prod\.example to them and permits it, in the Network section/,
    ],
    [
      { profile: { secretNames: ["API_TOKEN"] } },
      /^An admin of the organization sets API_TOKEN under Secrets on the page of the server\. Never ask for a secret value/,
    ],
    [{ server: { dockerfilePath: null } }, /^Add a Dockerfile to the folder of the server/],
    [{ server: { transports: ["sse"] } }, /^Add the Streamable HTTP or the stdio transport/],
    [
      { over: { providerProblem: () => "Sandboxes are not configured on this deployment." } },
      OPERATOR,
    ],
    [
      {
        profile: { secretNames: ["API_TOKEN"] },
        over: {
          sealingKey: () => ({
            ok: false,
            reason: "not_configured",
            message: "SANDBOX_SECRETS_KEY is not configured.",
          }),
        },
      },
      OPERATOR,
    ],
  ];
  for (const [one, expected] of cases) {
    const { step, message } = await refusalOf(one);
    assert.match(step ?? "", expected, message);
  }
});

test("a refusal that an agent can lift, or that a new run lifts, names no step of a person", async () => {
  const cases: Array<[Case, RegExp]> = [
    [{ image: false }, /no image yet/],
    [{ asked: "99999999-9999-4999-8999-999999999999" }, /no such version/],
    [{ server: { status: "missing" } }, /did not find this server in the code/],
    [{ ...hosts("open.example.com"), over: { productionHosts: lost } }, /Start the run again/],
    [
      { ...hosts("open.example.com"), over: { dns: { addresses: none, aliases: lost } } },
      /Start the run again\. If it stops again, take open\.example\.com off/,
    ],
    [
      {
        ...hosts("circle.example.com"),
        over: { dns: { addresses: none, aliases: async () => ["circle.example.com"] } },
      },
      /Take circle\.example\.com off the eval profile/,
    ],
    [
      { ...hosts("open.example.com"), over: { dns: { addresses: lost, aliases: none } } },
      /Start the run again/,
    ],
  ];
  for (const [one, expected] of cases) {
    const { step, message } = await refusalOf(one);
    assert.match(message, expected);
    assert.equal(step, null, message);
  }
});

test("the reference agent that cannot run needs an operator, and no push", async () => {
  const { deps, serverId } = await setup({
    agent: { problem: async () => "No model key.", run: async () => assert.fail("no run") },
  });
  const target = { kind: "mcp_task", serverId } as const;
  const answer = await mcpServerPort(() => deps).runtime(SUBJECT, target, undefined);
  assert.ok(!answer.ok);
  assert.equal(answer.message, "No model key.");
  assert.match(personStepOf(answer, PROJECT_ID, link)?.personStep ?? "", OPERATOR);
});
