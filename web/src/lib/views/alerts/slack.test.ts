import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { sealSecret } from "@/lib/platform/secret-box";
import { traceFilterFromSearch } from "@/lib/synthesis/traces/v2/filters";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { slackCaller, slackUploader } from "@/lib/views/slack/api";
import { SLACK_BOT_SCOPES, SLACK_FILE_SCOPES } from "@/lib/views/slack/app";
import { fakeSlack } from "@/lib/views/slack/test-support";
import type { AlertChartImage } from "./chart";
import { changeDestination, type DestinationActionDeps } from "./destination-actions";
import type { AlertNotice, AlertNotifier } from "./notifier";
import { alertFormQuery } from "./parse-rule";
import { slackNotifier as notifierOf, type SlackDeps } from "./slack";
import { slackMessage, slackTestMessage } from "./slack-message";
import { parseSlackWebhook } from "./slack-url";
import { type PostWebhook, postWebhook } from "./webhook-post";

const KEY = "k".repeat(64);
const URL_TEXT = "https://hooks.slack.com/services/T0/B0/s3cretABCD";
const ID = "55555555-5555-4555-8555-555555555555";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const CHANNEL = {
  id: "66666666-6666-4666-8666-666666666666",
  name: "#ops",
  kind: "slack_channel" as const,
  teamId: "T1",
  channelId: "C0000001",
  accessError: null,
  organizationId: "org",
};
const NOTICE: AlertNotice = {
  eventId: "e",
  kind: "fire",
  ruleId: "rule-1",
  ruleName: "Errors <!channel> & more",
  projectId: PROJECT,
  projectName: "Agent",
  query: alertFormQuery(formOf(metricQuery("error_rate", "rate"))),
  operator: "above",
  threshold: 0.5,
  windowMinutes: 5,
  value: 0.667,
  at: new Date("2026-11-24T10:00:00Z"),
  sentTo: [],
  incidentId: "77777777-7777-4777-8777-777777777777",
};

const CHART: AlertChartImage = {
  png: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  filename: "alert-rule-1.png",
  title: "Error rate · last hour",
  altText: "Error rate over the last hour.",
};

type Answer = (request: IncomingMessage, response: ServerResponse) => void;
const ok: Answer = (_, response) => response.end("ok");
let answer: Answer = ok;
let received: { method?: string; path?: string; type?: string; body: string }[] = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    received.push({
      method: request.method,
      path: request.url,
      type: request.headers["content-type"],
      body,
    });
    answer(request, response);
  });
});
let base: string;

/** The real post, to the local server in Slack's place. */
const toFake: PostWebhook = (url, body) => {
  assert.equal(url.origin, "https://hooks.slack.com");
  return postWebhook(new URL(url.pathname, base), body, 2_000);
};

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  answer = ok;
  received = [];
});
after(() => {
  server.closeAllConnections();
  server.close();
});

test("a fire and a recovery post the rule, the numbers and the links: the incident first", async () => {
  const notifier = slack();
  assert.deepEqual(await notifier.send(NOTICE), { sentTo: [ID], error: null });
  await notifier.send({ ...NOTICE, kind: "recovery", value: 0.1 });
  assert.deepEqual(
    received.map(({ method, path, type }) => [method, path, type]),
    Array(2).fill(["POST", "/services/T0/B0/s3cretABCD", "application/json"]),
  );
  const [fire, recovery] = received.map(({ body }) => JSON.parse(body).text as string);
  assert.equal(
    fire,
    ":rotating_light: Alert: *Errors &lt;!channel&gt; &amp; more* (Agent)\n" +
      "Value 66.7%. Alert when Error rate is above 50% over 5 minutes.\n" +
      `<https://ratel.test/project/${PROJECT}/alerts/incidents/${NOTICE.incidentId}|Open the incident> · ` +
      `<${tracesOf(fire)}|See the matching traces> · ` +
      `<https://ratel.test/project/${PROJECT}/alerts/rule-1|Open the alert>`,
  );
  const traces = new URL(tracesOf(fire));
  assert.deepEqual(
    [
      traces.origin,
      traces.pathname,
      ...["range", "from", "to"].map((name) => traces.searchParams.get(name)),
    ],
    [
      "https://ratel.test",
      `/project/${PROJECT}/traces/turns`,
      "exact",
      "2026-11-24T09:50:00.000Z",
      "2026-11-24T10:00:00.000Z",
    ],
  );
  assert.deepEqual(traceFilterFromSearch(traces.search), { status: "failed" });
  assert.match(recovery, /^:white_check_mark: Recovered: .*\nValue 10%\./);
  // A recovery links the incident too, then every trace of its window.
  assert.match(
    recovery.split("\n")[2],
    /^<[^|]+\/alerts\/incidents\/7{8}-[^|]+\|Open the incident> · <[^|]+\|See the traces> · /,
  );
  assert.deepEqual(traceFilterFromSearch(new URL(tracesOf(recovery)).search), {});
});

test("RTL-2424: a fire of a latency rule links to the traces at or over its threshold", async () => {
  const query = alertFormQuery(formOf(metricQuery("latency", "p95")));
  await slack().send({ ...NOTICE, query, threshold: 2000 });
  const fire = JSON.parse(received[0].body).text as string;
  assert.deepEqual(traceFilterFromSearch(new URL(tracesOf(fire)).search), { minDurationMs: 2000 });
});

test("a message without an incident or a traces link keeps the others", () => {
  const message = (links: { traces: string | null; incident: string | null }) =>
    slackMessage(NOTICE, { alert: "https://ratel.test/a", ...links })
      .text.split("\n")
      .at(-1);
  assert.equal(message({ traces: null, incident: null }), "<https://ratel.test/a|Open the alert>");
  assert.equal(
    message({ traces: null, incident: "https://ratel.test/i" }),
    "<https://ratel.test/i|Open the incident> · <https://ratel.test/a|Open the alert>",
  );
});

test("a name is one line of plain text in a message: no line of its own and no formatting", () => {
  const message = slackMessage(
    {
      ...NOTICE,
      ruleName: "Errors\n*Recovered* _now_ ~not~ `x`\u0000\u202E",
      projectName: "A\r\n*B*",
    },
    { alert: "https://ratel.test/a", traces: null, incident: null },
  ).text;
  const lines = message.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], ":rotating_light: Alert: *Errors ∗Recovered∗ ˍnowˍ ∼not∼ ˋxˋ* (A ∗B∗)");
  assert.doesNotMatch(
    lines[0].slice(lines[0].indexOf("*") + 1, lines[0].lastIndexOf("*")),
    /[*_~`]/,
  );
  assert.equal(
    slackTestMessage("Ops\n*Alert*", "Agent").text,
    "Test message from Ratel: *Ops ∗Alert∗* (Agent) receives alerts here.",
  );
});

test("a destination name is one line of text", async () => {
  const deps = actionDeps([], () => {});
  for (const name of ["Ops\n*Alert*", "Ops\u0000", "Ops\u202E"]) {
    const result = await changeDestination(
      { projectId: PROJECT, action: "add", name, url: URL_TEXT },
      deps,
    );
    assert.ok(!result.ok, JSON.stringify(name));
    assert.match(result.error, /one line of plain text/);
  }
});

test("a non-2xx answer, a redirect, a timeout and a dead host are failures", async () => {
  const cases: [Answer, RegExp][] = [
    [respond(404, "no_service"), /^Ops: Slack answered 404 \(no_service\)\.$/],
    [respond(500, `<html>${URL_TEXT}</html>`), /^Ops: Slack answered 500\.$/],
    [
      (_, response) => response.writeHead(302, { location: `${base}/elsewhere` }).end(),
      /^Ops: Slack answered 302\.$/,
    ],
    [() => {}, /^Ops: Slack did not answer in 2 seconds\.$/],
    [(request) => request.socket.destroy(), /^Ops: Slack could not be reached\.$/],
  ];
  for (const [next, error] of cases) {
    answer = next;
    received = [];
    const outcome = await slack().send(NOTICE);
    assert.deepEqual(outcome.sentTo, []);
    assert.match(outcome.error ?? "", error);
    assert.equal(received.length, 1);
  }
});

test("a retry goes only where the message did not arrive", async () => {
  assert.deepEqual(await slack().send({ ...NOTICE, sentTo: [ID] }), { sentTo: [ID], error: null });
  assert.deepEqual(received, []);
});

test("the stored address is opened and checked again before a send", async () => {
  const moved = slack({ sealedUrl: sealSecret(URL_TEXT, "alert_destinations:other", KEY) });
  assert.match((await moved.send(NOTICE)).error ?? "", /cannot be opened/);
  const elsewhere = slack({
    sealedUrl: sealSecret("https://evil.test/x", `alert_destinations:${ID}`, KEY),
  });
  assert.match((await elsewhere.send(NOTICE)).error ?? "", /not a Slack address/);
  assert.deepEqual(received, []);
});

test("only https://hooks.slack.com/ is an address", () => {
  assert.equal(parseSlackWebhook(` ${URL_TEXT} `)?.href, URL_TEXT);
  for (const refused of [
    "http://hooks.slack.com/services/T/B/x",
    "https://hooks.slack.com.evil.test/services/x",
    "https://evil.test/hooks.slack.com/services/x",
    "https://user:pass@hooks.slack.com/services/x",
    "https://user@hooks.slack.com/services/x",
    "https://hooks.slack.com@evil.test/services/x",
    "https://hooks.slack.com:8443/services/x",
    "https://hooks.slack.com./services/x",
    "https://hooks.slack.com/",
    "https://hooks.slack.com/services/x?u=1",
    "javascript:alert(1)",
    "",
    null,
  ])
    assert.equal(parseSlackWebhook(refused), null, String(refused));
});

test("add, test and remove never repeat the URL, whoever asks", async () => {
  const seen: unknown[] = [];
  const created: { name: string; url: URL }[] = [];
  const deps = actionDeps(seen, (input) => created.push(input));
  const added = await changeDestination(
    { projectId: PROJECT, action: "add", name: " Ops ", url: URL_TEXT },
    deps,
  );
  assert.deepEqual(added, { ok: true, destinationId: ID });
  assert.deepEqual([created[0].name, created[0].url.href], ["Ops", URL_TEXT]);
  const run = (input: Record<string, unknown>, over: Partial<DestinationActionDeps> = {}) =>
    changeDestination({ projectId: PROJECT, ...input }, { ...deps, ...over });
  const results = [
    added,
    await run({ action: "add", name: "Ops", url: "http://hooks.slack.com/services/s3cretABCD" }),
    await run({ action: "add", name: "Ops", url: "https://u:p@hooks.slack.com/s3cretABCD" }),
    await run({ action: "add", name: "Ops", url: URL_TEXT }, { canSeal: () => false }),
    await run({ action: "add", name: "Ops", url: URL_TEXT }, { isRestricted: async () => true }),
    await run(
      { action: "add", name: "Ops", url: URL_TEXT },
      { findProjectScope: async () => null },
    ),
    await run(
      { action: "test", destinationId: ID },
      { post: async () => ({ ok: false, error: "Slack answered 404." }) },
    ),
    await run({ action: "test", destinationId: ID }, { sealed: async () => null }),
    await run({ action: "remove", destinationId: "x" }),
  ];
  assert.deepEqual(
    results.map((result) => result.ok),
    [true, ...Array(8).fill(false)],
  );
  assert.equal(created.length, 1);
  assert.deepEqual(results[6], { ok: false, error: "Slack answered 404." });
  assert.ok((await run({ action: "test", destinationId: ID })).ok);
  assert.ok((await run({ action: "remove", destinationId: ID })).ok);
  assert.doesNotMatch(JSON.stringify([results, seen]), /s3cret|\/services/);
});

test("a channel goes by the app, beside a webhook; what the app could not do is kept", async () => {
  const kept: (string | null)[] = [];
  let code: string | null = "not_in_channel";
  const send = (accessError: string | null = null) =>
    slackNotifier({
      ...slackDeps(),
      destinationsOf: async () => [sealedRow(), { ...CHANNEL, accessError }],
      workspace: {
        connection: async () => ({
          organizationId: "org",
          teamId: "T1",
          teamName: "Acme",
          lost: false,
          sealedToken: sealSecret("xoxb-s3cret", "slack_connections:org", KEY),
          scopes: null,
        }),
        markLost: async () => {},
        call: async () => (code ? { ok: false, code } : { ok: true, data: {} }),
        key: KEY,
      },
      recordAccess: async (_, error) => {
        kept.push(error);
      },
    }).send(NOTICE);
  assert.deepEqual(await send(), {
    sentTo: [ID],
    error: "#ops: This app is not in the channel: invite it with /invite.",
  });
  code = "timeout";
  assert.match((await send()).error ?? "", /did not answer in time/);
  code = null;
  const sent = await send("not_in_channel");
  assert.deepEqual([sent.sentTo.sort(), sent.error], [[ID, CHANNEL.id], null]);
  await send();
  assert.deepEqual(kept, ["not_in_channel", null]);
});

test("a message the app posted keeps its channel and ts, for a reply in its thread", async () => {
  const kept: unknown[] = [];
  const send = (over: Partial<SlackDeps> = {}) =>
    slackNotifier({
      ...slackDeps(),
      destinationsOf: async () => [sealedRow(), CHANNEL],
      workspace: appWorkspace(async () => ({ ok: true, data: { ts: "1700000000.000100" } })),
      recordMessage: async (message) => {
        kept.push(message);
      },
      ...over,
    }).send(NOTICE);
  const sent = await send();
  assert.deepEqual([sent.sentTo.sort(), sent.error], [[ID, CHANNEL.id], null]);
  // A webhook has no thread: only the app's message is kept.
  assert.deepEqual(kept, [
    {
      eventId: NOTICE.eventId,
      destinationId: CHANNEL.id,
      organizationId: "org",
      teamId: "T1",
      channelId: "C0000001",
      ts: "1700000000.000100",
    },
  ]);
  // A failed write does not fail a message that arrived.
  const arrived = await send({
    recordMessage: async () => {
      throw new Error("db");
    },
  });
  assert.deepEqual([arrived.sentTo.sort(), arrived.error], [[ID, CHANNEL.id], null]);
});

test("a database failure neither throws nor repeats a message that arrived", async () => {
  const broken = async () => {
    throw new Error("db");
  };
  const workspace = slackDeps().workspace;
  const send = (over: Partial<SlackDeps>) =>
    slackNotifier({
      ...slackDeps(),
      destinationsOf: async () => [sealedRow(), { ...CHANNEL, accessError: "is_archived" }],
      ...over,
    }).send(NOTICE);
  assert.deepEqual(await send({ workspace: { ...workspace, connection: broken } }), {
    sentTo: [ID],
    error: "#ops: The message could not be sent.",
  });
  const arrived = await send({
    workspace: {
      ...workspace,
      connection: async () => ({
        organizationId: "org",
        teamId: "T1",
        teamName: "Acme",
        lost: false,
        sealedToken: sealSecret("xoxb-s3cret", "slack_connections:org", KEY),
        scopes: null,
      }),
      call: async () => ({ ok: true, data: {} }),
      key: KEY,
    },
    recordAccess: broken,
  });
  assert.equal(arrived.error, null);
});

test("a channel without access is saved with the invite; a lost connection saves nothing", async () => {
  const created: unknown[] = [];
  const add = (over: Partial<DestinationActionDeps>, channelId: unknown = CHANNEL.channelId) =>
    changeDestination(
      { projectId: PROJECT, action: "add_channel", channelId },
      {
        ...actionDeps([], () => {}),
        createChannel: async (input) => {
          created.push([input.name, input.accessError]);
          return ID;
        },
        ...over,
      },
    );
  assert.deepEqual(await add({}), { ok: true, destinationId: ID });
  assert.deepEqual(
    await add({
      channelAccess: async () => ({ ok: false, code: "channel_not_found", teamId: "T1" }),
    }),
    {
      ok: true,
      destinationId: ID,
      warning: "This app is not in the channel: invite it with /invite.",
    },
  );
  assert.deepEqual(created, [
    ["#ops", null],
    [CHANNEL.channelId, "channel_not_found"],
  ]);
  assert.deepEqual(
    await add({ channelAccess: async () => ({ ok: false, code: "token_revoked", teamId: "T1" }) }),
    { ok: false, error: "Slack is disconnected: connect again." },
  );
  assert.equal((await add({}, "ops")).ok, false);
  assert.equal((await add({ createChannel: async () => "taken" as const })).ok, false);
  assert.equal(created.length, 2);
});

test("a fire posts its text, then its chart, to a channel of the app; a recovery only its text", async () => {
  const app = await appSlack();
  try {
    const charts: string[] = [];
    const notifier = app.notifier({
      chart: async (notice) => {
        charts.push(notice.kind);
        return notice.kind === "fire" ? CHART : null;
      },
    });
    assert.deepEqual(await notifier.send(NOTICE), { sentTo: [CHANNEL.id], error: null });
    assert.deepEqual(
      app.slack.received.map(({ path }) => path),
      [
        "/api/chat.postMessage",
        "/api/conversations.info",
        "/api/files.getUploadURLExternal",
        "/api/files.completeUploadExternal",
      ],
    );
    assert.deepEqual(app.slack.received[3].params, {
      files: JSON.stringify([{ id: "F0000001", title: CHART.title }]),
      channel_id: CHANNEL.channelId,
    });
    assert.deepEqual(
      app.slack.uploads.map(({ bytes }) => bytes),
      [[...CHART.png]],
    );
    app.slack.received = [];
    await notifier.send({ ...NOTICE, kind: "recovery", value: 0.1 });
    assert.deepEqual(
      app.slack.received.map(({ path }) => path),
      ["/api/chat.postMessage"],
    );
    assert.deepEqual(charts, ["fire"]);
  } finally {
    app.slack.close();
  }
});

test("the chart is the send's follow-up: the send posts the text only", async () => {
  const app = await appSlack();
  try {
    const { followUp, ...outcome } = await notifierOf({
      ...slackDeps(),
      destinationsOf: async () => [CHANNEL],
      chart: async () => CHART,
      workspace: app.workspace(),
    }).send(NOTICE);
    assert.deepEqual(outcome, { sentTo: [CHANNEL.id], error: null });
    assert.deepEqual(
      app.slack.received.map(({ path }) => path),
      ["/api/chat.postMessage"],
    );
    await followUp?.();
    assert.equal(app.slack.received.at(-1)?.path, "/api/files.completeUploadExternal");
  } finally {
    app.slack.close();
  }
});

test("a webhook keeps the text only: no chart is made", async () => {
  let charts = 0;
  const notifier = slackNotifier({
    ...slackDeps(),
    destinationsOf: async () => [sealedRow()],
    chart: async () => {
      charts += 1;
      return CHART;
    },
  });
  assert.deepEqual(await notifier.send(NOTICE), { sentTo: [ID], error: null });
  assert.equal(received.length, 1);
  assert.equal(charts, 0);
});

test("no chart, a failed chart, a failed upload or no files:write: the text arrives once", async () => {
  const app = await appSlack();
  try {
    const paths = () => app.slack.received.map(({ path }) => path);
    const send = async (over: Partial<SlackDeps>) => {
      app.slack.received = [];
      return app.notifier(over).send(NOTICE);
    };
    const sent = { sentTo: [CHANNEL.id], error: null };
    assert.deepEqual(await send({ chart: async () => null }), sent);
    assert.deepEqual(paths(), ["/api/chat.postMessage"]);
    assert.deepEqual(
      await send({
        chart: async () => {
          throw new Error("render");
        },
      }),
      sent,
    );
    assert.deepEqual(paths(), ["/api/chat.postMessage"]);
    app.slack.uploadStatus = 500;
    assert.deepEqual(await send({}), sent);
    assert.deepEqual(paths(), [
      "/api/chat.postMessage",
      "/api/conversations.info",
      "/api/files.getUploadURLExternal",
    ]);
    app.slack.uploadStatus = 200;
    app.scopes = [...SLACK_BOT_SCOPES];
    assert.deepEqual(await send({}), sent);
    assert.deepEqual(paths(), ["/api/chat.postMessage"]);
    app.scopes = null;
    assert.deepEqual(await send({}), sent);
    assert.deepEqual(paths(), ["/api/chat.postMessage"]);
    // Slack's own refusal of the scope: the text arrived, the channel keeps no error.
    app.scopes = [...SLACK_BOT_SCOPES, ...SLACK_FILE_SCOPES];
    app.refuseFiles = true;
    assert.deepEqual(await send({}), sent);
    assert.deepEqual(paths(), [
      "/api/chat.postMessage",
      "/api/conversations.info",
      "/api/files.getUploadURLExternal",
    ]);
    assert.deepEqual(app.kept, []);
  } finally {
    app.slack.close();
  }
});

test("a slow upload of the chart holds the message for its deadline at most", async () => {
  const app = await appSlack();
  try {
    const answer = app.slack.answer;
    // Slack never answers the upload URL request: the text is in, the chart hangs.
    app.slack.answer = (request, response) => {
      if (request.path !== "/api/files.getUploadURLExternal") answer(request, response);
    };
    const startedAt = Date.now();
    assert.deepEqual(await app.notifier({ chartUploadMs: 100 }).send(NOTICE), {
      sentTo: [CHANNEL.id],
      error: null,
    });
    assert.ok(Date.now() - startedAt < 1_500, `${Date.now() - startedAt} ms`);
  } finally {
    app.slack.close();
  }
});

test("a retry posts neither the text nor the chart again where the text arrived", async () => {
  const app = await appSlack();
  try {
    let fail = true;
    const notifier = app.notifier({
      destinationsOf: async () => [sealedRow(), CHANNEL],
      post: async (url, body) => (fail ? { ok: false, error: "down" } : toFake(url, body)),
    });
    const first = await notifier.send(NOTICE);
    assert.deepEqual(first.sentTo, [CHANNEL.id]);
    assert.equal(app.slack.uploads.length, 1);
    fail = false;
    app.slack.received = [];
    assert.deepEqual(await notifier.send({ ...NOTICE, sentTo: first.sentTo }), {
      sentTo: [CHANNEL.id, ID],
      error: null,
    });
    assert.deepEqual(app.slack.received, []);
    assert.equal(app.slack.uploads.length, 1);
    assert.equal(received.length, 1);
  } finally {
    app.slack.close();
  }
});

/** The app's channel on a fake Slack that takes files. */
async function appSlack() {
  const slackServer = await fakeSlack();
  const app = {
    slack: slackServer,
    scopes: [...SLACK_BOT_SCOPES, ...SLACK_FILE_SCOPES] as string[] | null,
    refuseFiles: false,
    kept: [] as (string | null)[],
    notifier: (over: Partial<SlackDeps>) =>
      slackNotifier({
        ...slackDeps(),
        destinationsOf: async () => [CHANNEL],
        chart: async () => CHART,
        workspace: app.workspace(),
        recordAccess: async (_, error) => {
          app.kept.push(error);
        },
        ...over,
      }),
    workspace: () => ({
      connection: async () => ({
        organizationId: "org",
        teamId: "T1",
        teamName: "Acme",
        lost: false,
        sealedToken: sealSecret("xoxb-s3cret", "slack_connections:org", KEY),
        scopes: app.scopes,
      }),
      markLost: async () => {},
      call: slackCaller(slackServer.url, 2_000),
      upload: slackUploader(slackServer.url, 2_000),
      key: KEY,
    }),
  };
  slackServer.answer = ({ path }, response) => {
    if (path === "/api/files.getUploadURLExternal" && app.refuseFiles)
      return response.end(JSON.stringify({ ok: false, error: "missing_scope" }));
    if (path === "/api/conversations.info")
      return response.end(JSON.stringify({ ok: true, channel: { is_member: true } }));
    response.end(
      JSON.stringify(
        path === "/api/files.getUploadURLExternal"
          ? { ok: true, upload_url: `${slackServer.url}/upload/v1/abc`, file_id: "F0000001" }
          : { ok: true, ts: "1700000000.000100" },
      ),
    );
  };
  return app;
}

/** The notifier, with its follow-up (the chart) run after each send, as the delivery runs it. */
function slackNotifier(deps: SlackDeps): AlertNotifier {
  const notifier = notifierOf(deps);
  return {
    async send(notice) {
      const { followUp, ...outcome } = await notifier.send(notice);
      await followUp?.();
      return outcome;
    },
  };
}

function slack(over: { sealedUrl?: string } = {}) {
  return slackNotifier({
    ...slackDeps(),
    destinationsOf: async () => [sealedRow(over.sealedUrl)],
  });
}

function appWorkspace(call: SlackDeps["workspace"]["call"]): SlackDeps["workspace"] {
  return {
    connection: async () => ({
      organizationId: "org",
      teamId: "T1",
      teamName: "Acme",
      lost: false,
      sealedToken: sealSecret("xoxb-s3cret", "slack_connections:org", KEY),
      scopes: null,
    }),
    markLost: async () => {},
    call,
    key: KEY,
  };
}

function slackDeps(): SlackDeps {
  return {
    recordMessage: async () => {},
    destinationsOf: async () => [],
    post: toFake,
    workspace: {
      connection: async () => null,
      markLost: async () => {},
      call: async () => ({ ok: false, code: "unreachable" }),
    },
    recordAccess: async () => {},
    chart: async () => null,
    baseUrl: "https://ratel.test",
    key: KEY,
  };
}

function sealedRow(sealedUrl = sealSecret(URL_TEXT, `alert_destinations:${ID}`, KEY)) {
  return { id: ID, name: "Ops", kind: "webhook" as const, lastFour: "ABCD", sealedUrl };
}

function respond(status: number, body: string): Answer {
  return (_, response) => response.writeHead(status).end(body);
}

function actionDeps(
  seen: unknown[],
  onCreate: (input: { name: string; url: URL }) => void,
): DestinationActionDeps {
  return {
    getSession: async () => ({ user: { id: "u", externalId: "ext" } }),
    findProjectScope: async (id) => ({ project: { id }, organization: { id: "org" } }),
    isRestricted: async () => false,
    canSeal: () => true,
    create: async (input) => {
      onCreate(input);
      return ID;
    },
    channelAccess: async () => ({ ok: true, teamId: "T1", name: "ops" }),
    createChannel: async () => ID,
    remove: async () => true,
    sealed: async () => sealedRow(),
    post: async () => ({ ok: true }),
    projectName: async () => "Agent",
    observe: async (fields) => {
      seen.push(fields);
    },
  };
}

/** The traces address of a message: the first link of its last line. */
function tracesOf(message: string): string {
  const link = message
    .split("\n")
    .at(-1)
    ?.match(/<([^|>]+)\|See the (?:matching )?traces>/)?.[1];
  assert.ok(link, message);
  return link;
}
