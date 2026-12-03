import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { SecretBoxError } from "@/lib/platform/secret-box";
import { MAX_AGE_SECONDS, slackSignatureValid, verifySlackRequest } from "./signature";

const SIGNING = "8f742231b10e8888abcd99yyyzzz85a5";
const OTHER = "0000000000000000000000000000000a";
const NOW = new Date("2026-11-30T12:00:00Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

function sign(body: string, timestamp: number, secret: string = SIGNING): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

function interaction(teamId: string): string {
  return new URLSearchParams({
    payload: JSON.stringify({ type: "block_actions", team: { id: teamId }, user: { id: "U1" } }),
  }).toString();
}

function headers(body: string, timestamp: number, secret?: string): Headers {
  return new Headers({
    "x-slack-request-timestamp": String(timestamp),
    "x-slack-signature": sign(body, timestamp, secret),
  });
}

test("a request signed with the secret, now, is valid", () => {
  const body = "token=x&team_id=T1";
  const signed = { body, timestamp: String(NOW_SECONDS), signature: sign(body, NOW_SECONDS) };
  assert.equal(slackSignatureValid(signed, SIGNING, NOW), true);
});

test("a request signed with another secret, or changed after signing, is refused", () => {
  const body = "token=x&team_id=T1";
  const timestamp = String(NOW_SECONDS);
  assert.equal(
    slackSignatureValid(
      { body, timestamp, signature: sign(body, NOW_SECONDS, OTHER) },
      SIGNING,
      NOW,
    ),
    false,
  );
  assert.equal(
    slackSignatureValid(
      { body: `${body}&x=1`, timestamp, signature: sign(body, NOW_SECONDS) },
      SIGNING,
      NOW,
    ),
    false,
  );
  for (const signature of ["", "v0=", "v1=abc", "v0=zz", sign(body, NOW_SECONDS).slice(0, -2)])
    assert.equal(slackSignatureValid({ body, timestamp, signature }, SIGNING, NOW), false);
});

test("a replayed request, signed more than five minutes ago or in the future, is refused", () => {
  const body = "token=x&team_id=T1";
  for (const at of [NOW_SECONDS - MAX_AGE_SECONDS - 1, NOW_SECONDS + MAX_AGE_SECONDS + 1]) {
    const signed = { body, timestamp: String(at), signature: sign(body, at) };
    assert.equal(slackSignatureValid(signed, SIGNING, NOW), false);
  }
  const edge = NOW_SECONDS - MAX_AGE_SECONDS;
  assert.equal(
    slackSignatureValid(
      { body, timestamp: String(edge), signature: sign(body, edge) },
      SIGNING,
      NOW,
    ),
    true,
  );
  for (const timestamp of ["", "abc", "1.5", "-1"])
    assert.equal(
      slackSignatureValid({ body, timestamp, signature: sign(body, NOW_SECONDS) }, SIGNING, NOW),
      false,
    );
});

test("verifySlackRequest finds the organizations of the team whose secret signed it", async () => {
  const body = interaction("T1");
  const deps = {
    organizationsOfTeam: async (teamId: string) => (teamId === "T1" ? ["org-a", "org-b"] : []),
    signingSecret: async (organizationId: string) =>
      organizationId === "org-a" ? OTHER : organizationId === "org-b" ? SIGNING : null,
    now: () => NOW,
  };
  assert.deepEqual(await verifySlackRequest(body, headers(body, NOW_SECONDS), deps), {
    ok: true,
    teamId: "T1",
    organizationIds: ["org-b"],
  });
  const form = "team_id=T1&user_id=U1&command=%2Fratel";
  assert.deepEqual(await verifySlackRequest(form, headers(form, NOW_SECONDS), deps), {
    ok: true,
    teamId: "T1",
    organizationIds: ["org-b"],
  });
});

test("verifySlackRequest refuses a bad signature, an unknown team and no secret", async () => {
  const body = interaction("T1");
  const known = {
    organizationsOfTeam: async () => ["org-a"],
    signingSecret: async () => SIGNING,
    now: () => NOW,
  };
  const refused = { ok: false, status: 401 };
  assert.deepEqual(
    await verifySlackRequest(body, headers(body, NOW_SECONDS, OTHER), known),
    refused,
  );
  assert.deepEqual(
    await verifySlackRequest(body, headers(body, NOW_SECONDS - 3_600), known),
    refused,
  );
  assert.deepEqual(await verifySlackRequest(body, new Headers(), known), refused);
  assert.deepEqual(
    await verifySlackRequest(body, headers(body, NOW_SECONDS), {
      ...known,
      organizationsOfTeam: async () => [],
    }),
    refused,
  );
  assert.deepEqual(
    await verifySlackRequest(body, headers(body, NOW_SECONDS), {
      ...known,
      signingSecret: async () => null,
    }),
    refused,
  );
  assert.deepEqual(
    await verifySlackRequest("payload=%7Bnot", headers("payload=%7Bnot", NOW_SECONDS), known),
    refused,
  );
});

test("a secret that cannot be opened counts as none", async () => {
  const body = interaction("T1");
  const result = await verifySlackRequest(body, headers(body, NOW_SECONDS), {
    organizationsOfTeam: async () => ["org-a", "org-b"],
    signingSecret: async (organizationId: string) => {
      if (organizationId === "org-a") throw new SecretBoxError("cannot open");
      return SIGNING;
    },
    now: () => NOW,
  });
  assert.deepEqual(result, { ok: true, teamId: "T1", organizationIds: ["org-b"] });
});

test("an Events API JSON body names its workspace with team_id", async () => {
  const body = JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event: { type: "message" },
  });
  const verified = await verifySlackRequest(body, headers(body, NOW_SECONDS), {
    organizationsOfTeam: async (teamId) => (teamId === "T1" ? ["org-1"] : []),
    signingSecret: async () => SIGNING,
    now: () => NOW,
  });
  assert.deepEqual(verified, { ok: true, teamId: "T1", organizationIds: ["org-1"] });
});
