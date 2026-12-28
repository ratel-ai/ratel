import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { inspect } from "node:util";
import sodium from "libsodium-wrappers";
import { createOctokitGitHubApp, TOKEN_REFRESH_MARGIN_MS } from "./octokit";
import { type GitHubApp, GitHubAppError, MAX_TAGS } from "./port";

const SHA = "a".repeat(40);
const REPOSITORY = { installationId: 77, fullName: "acme/support-agent" };
const TOKEN = "ghs_s3cr3tInstallationToken0123456789";
const { privateKey: PRIVATE_KEY } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
/** A line of the key's body: what a leak of the key would show. */
const KEY_LINE = PRIVATE_KEY.split("\n")[1] as string;

type Route = (url: URL, init: RequestInit) => Response | undefined;

/** A stub GitHub: each request goes to the first route that answers it. */
function stubGitHub(routes: Route[], now = () => new Date()) {
  const calls: Array<{ method: string; path: string; authorization: string | null }> = [];
  const waits: number[] = [];
  const fetchStub = async (input: string | URL | Request, init: RequestInit = {}) => {
    const raw = new URL(typeof input === "string" ? input : input.toString());
    // Octokit escapes the slashes of a `{path}` parameter.
    const url = new URL(decodeURIComponent(raw.pathname) + raw.search, raw.origin);
    const headers = new Headers(init.headers);
    calls.push({
      method: init.method ?? "GET",
      path: url.pathname,
      authorization: headers.get("authorization"),
    });
    for (const route of routes) {
      const response = route(url, init);
      if (response) return response;
    }
    return json(404, { message: "Not Found" });
  };
  const app = createOctokitGitHubApp({
    appId: "123",
    privateKey: PRIVATE_KEY,
    fetch: fetchStub as typeof fetch,
    now,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { app, calls, waits };
}

const mintToken: Route = (url, init) =>
  init.method === "POST" && url.pathname === "/app/installations/77/access_tokens"
    ? json(201, { token: TOKEN, expires_at: new Date(Date.now() + 60 * 60_000).toISOString() })
    : undefined;

test("reads a tree as the installation and maps each entry type", async () => {
  const { app, calls } = stubGitHub([
    mintToken,
    (url) =>
      url.pathname === `/repos/acme/support-agent/git/trees/${SHA}` &&
      url.searchParams.get("recursive") === "true"
        ? json(200, {
            sha: SHA,
            truncated: false,
            tree: [
              { path: "agent", type: "tree", mode: "040000" },
              { path: "agent/main.py", type: "blob", mode: "100644", size: 12 },
              { path: "link", type: "blob", mode: "120000", size: 6 },
              { path: "vendor/lib", type: "commit", mode: "160000" },
            ],
          })
        : undefined,
  ]);

  const tree = await app.readTree(REPOSITORY, SHA);

  assert.deepEqual(tree, {
    sha: SHA,
    truncated: false,
    entries: [
      { path: "agent", type: "dir" },
      { path: "agent/main.py", type: "file", size: 12 },
      { path: "link", type: "symlink" },
      { path: "vendor/lib", type: "submodule" },
    ],
  });
  const read = calls.find((call) => call.path.includes("/git/trees/"));
  assert.equal(read?.authorization, `token ${TOKEN}`);
});

test("reads a raw file, as text or as bytes, and null for a missing path", async () => {
  const { app } = stubGitHub([
    mintToken,
    (url) =>
      url.pathname === "/repos/acme/support-agent/contents/agent/main.py"
        ? new Response("print('hi')\n", {
            headers: { "content-type": "text/plain; charset=utf-8" },
          })
        : undefined,
    (url) =>
      url.pathname === "/repos/acme/support-agent/contents/data.bin"
        ? new Response("bytes", { headers: { "content-type": "application/vnd.github.raw" } })
        : undefined,
  ]);

  assert.equal(await app.readFile(REPOSITORY, SHA, "agent/main.py"), "print('hi')\n");
  assert.equal(await app.readFile(REPOSITORY, SHA, "data.bin"), "bytes");
  assert.equal(await app.readFile(REPOSITORY, SHA, "missing.txt"), null);
});

/** A GitHub that answers the installation's token, and every other request with `answers` in turn. */
function stubAnswers(...answers: Array<() => Response>) {
  let next = 0;
  const stub = stubGitHub([mintToken, () => answers[Math.min(next++, answers.length - 1)]?.()]);
  const sent = () => stub.calls.filter((call) => !call.path.endsWith("/access_tokens")).length;
  return { ...stub, sent };
}

const fails = (status: number) => () => json(status, { message: `Failed for ${TOKEN}` });
const text = () => new Response("hi", { headers: { "content-type": "text/plain" } });
/** What Node's `fetch` throws when the connection breaks. */
const connectionBreaks = () => {
  throw new TypeError("fetch failed", { cause: new Error("read ECONNRESET") });
};

test("a read passes after a short GitHub fault or a broken connection", async () => {
  for (const fault of [fails(500), fails(503), connectionBreaks]) {
    const { app, sent, waits } = stubAnswers(fault, text);
    assert.equal(await app.readFile(REPOSITORY, SHA, "a.py"), "hi");
    assert.equal(sent(), 2);
    assert.deepEqual(waits, [500]);
  }
});

test("each read stops after 3 requests, with the operation and the last status", async () => {
  const reads: Array<[string, (app: GitHubApp) => Promise<unknown>]> = [
    ["read_file", (app) => app.readFile(REPOSITORY, SHA, "a.py")],
    ["read_tree", (app) => app.readTree(REPOSITORY, SHA)],
    ["branch_head", (app) => app.branchHead(REPOSITORY, "main")],
    ["commit_of", (app) => app.commitOf(REPOSITORY, SHA)],
    ["list_tags", (app) => app.listTags(REPOSITORY)],
    ["compare_commits", (app) => app.compareCommits(REPOSITORY, "a", "b")],
    ["find_open_pull_request", (app) => app.findOpenPullRequest(REPOSITORY, "ratel/setup")],
    ["download_tarball", (app) => app.downloadTarball(REPOSITORY, SHA)],
    ["download_tarball", (app) => app.downloadTarball(REPOSITORY, SHA, { maxBytes: 10 })],
  ];
  for (const [operation, read] of reads) {
    const { app, sent, waits } = stubAnswers(fails(500), fails(500), fails(502));
    await assert.rejects(read(app), (error: unknown) => {
      assert.ok(error instanceof GitHubAppError);
      assert.equal(error.message, `GitHub ${operation} failed (HTTP 502)`);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(sent(), 3, operation);
    assert.deepEqual(waits, [500, 2000], operation);
  }
});

test("a 4xx answer, a tarball past the limit and an error that is not GitHub's are not retried", async () => {
  for (const status of [403, 429]) {
    const { app, sent } = stubAnswers(fails(status));
    await assert.rejects(app.readFile(REPOSITORY, SHA, "a.py"), { status });
    assert.equal(sent(), 1);
  }
  const missing = stubAnswers(fails(404));
  assert.equal(await missing.app.readFile(REPOSITORY, SHA, "a.py"), null);
  assert.equal(missing.sent(), 1);

  const large = stubAnswers(() => new Response("more than ten bytes"));
  await assert.rejects(large.app.downloadTarball(REPOSITORY, SHA, { maxBytes: 10 }), {
    name: "TarballTooLargeError",
  });
  assert.equal(large.sent(), 1);

  // A tree without its list: the adapter's own code throws, with no status.
  const broken = stubAnswers(() => json(200, { sha: SHA }));
  await assert.rejects(broken.app.readTree(REPOSITORY, SHA), { status: null });
  assert.equal(broken.sent(), 1);
});

test("an operation that writes sends a failed request once", async () => {
  const writes: Array<(app: GitHubApp) => Promise<unknown>> = [
    (app) => app.upsertIssueComment(REPOSITORY, 12, "before-after", "v1"),
    (app) => app.putRepositorySecret(REPOSITORY, "RATEL_API_KEY", "value"),
    (app) =>
      app.createPullRequest(REPOSITORY, { title: "t", body: "b", head: "ratel/x", base: "main" }),
    (app) =>
      app.writeBranch(REPOSITORY, {
        branch: "ratel/setup",
        baseSha: SHA,
        force: false,
        message: "x",
        files: {},
      }),
  ];
  for (const write of writes) {
    const { app, sent, waits } = stubAnswers(fails(500));
    await assert.rejects(write(app), { name: "GitHubAppError", status: 500 });
    assert.equal(sent(), 1);
    assert.deepEqual(waits, []);
  }
});

test("lists an installation's repositories with the type of their owner", async () => {
  const { app } = stubGitHub([
    mintToken,
    (url) => {
      if (url.pathname !== "/installation/repositories") return undefined;
      const response = json(200, {
        total_count: 3,
        repositories: [
          {
            id: 1,
            full_name: "acme/support-agent",
            default_branch: "main",
            private: true,
            owner: { login: "acme", type: "Organization" },
          },
          {
            id: 2,
            full_name: "ana/agent",
            default_branch: "dev",
            private: false,
            owner: { login: "ana", type: "User" },
          },
          {
            id: 3,
            full_name: "bot/agent",
            default_branch: "main",
            private: false,
            owner: { login: "bot", type: "Bot" },
          },
        ],
      });
      // Octokit's paginate reads the response URL.
      Object.defineProperty(response, "url", { value: url.toString() });
      return response;
    },
  ]);

  const repositories = await app.listInstallationRepositories(77);

  assert.deepEqual(repositories, [
    {
      id: 1,
      fullName: "acme/support-agent",
      defaultBranch: "main",
      private: true,
      ownerType: "Organization",
    },
    { id: 2, fullName: "ana/agent", defaultBranch: "dev", private: false, ownerType: "User" },
    { id: 3, fullName: "bot/agent", defaultBranch: "main", private: false },
  ]);
});

test("lists tags with their commit, page by page, and stops at MAX_TAGS", async () => {
  const pages: number[] = [];
  const { app } = stubGitHub([
    mintToken,
    (url) => {
      if (url.pathname !== "/repos/acme/support-agent/tags") return undefined;
      const page = Number(url.searchParams.get("page") ?? "1");
      pages.push(page);
      const tags = Array.from({ length: 100 }, (_, i) => ({
        name: `v1.${page}.${i}`,
        commit: { sha: SHA, url: "" },
      }));
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      const response = new Response(JSON.stringify(tags), {
        status: 200,
        headers: { "content-type": "application/json", link: `<${next}>; rel="next"` },
      });
      Object.defineProperty(response, "url", { value: url.toString() });
      return response;
    },
  ]);

  const tags = await app.listTags(REPOSITORY);

  assert.equal(tags.length, MAX_TAGS);
  assert.deepEqual(tags[0], { name: "v1.1.0", sha: SHA });
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("reads a commit's full sha, and null when GitHub has none or the short sha is ambiguous", async () => {
  const { app } = stubGitHub([
    mintToken,
    (url) => {
      if (url.pathname === "/repos/acme/support-agent/commits/aaaaaaa")
        return json(200, { sha: SHA, files: [] });
      if (url.pathname === "/repos/acme/support-agent/commits/bbbbbbb")
        return json(422, { message: "No commit found for SHA: bbbbbbb" });
      return undefined;
    },
  ]);
  assert.equal(await app.commitOf(REPOSITORY, "aaaaaaa"), SHA);
  assert.equal(await app.commitOf(REPOSITORY, "bbbbbbb"), null);
  assert.equal(await app.commitOf(REPOSITORY, "ccccccc"), null);
});

test("keeps a token until 5 minutes before it expires", async () => {
  let clock = new Date("2026-11-30T10:00:00Z");
  let minted = 0;
  const { app } = stubGitHub(
    [
      (url, init) => {
        if (init.method !== "POST" || !url.pathname.endsWith("/access_tokens")) return undefined;
        minted += 1;
        const expiresAt = new Date(clock.getTime() + 60 * 60_000).toISOString();
        return json(201, { token: `${TOKEN}${minted}`, expires_at: expiresAt });
      },
    ],
    () => clock,
  );

  const first = await app.installationToken(77);
  clock = new Date(first.expiresAt.getTime() - TOKEN_REFRESH_MARGIN_MS - 1000);
  const second = await app.installationToken(77);
  clock = new Date(first.expiresAt.getTime() - TOKEN_REFRESH_MARGIN_MS + 1000);
  const third = await app.installationToken(77);

  assert.equal(second, first);
  assert.notEqual(third.reveal(), first.reveal());
  assert.equal(minted, 2);
});

test("the private key and the tokens appear in no error and no log", async () => {
  const output = captureOutput();
  const failures: unknown[] = [];
  try {
    // GitHub refuses the JWT: the failure is in the call that holds the private key.
    const refused = stubGitHub([
      (url) =>
        url.pathname.endsWith("/access_tokens")
          ? json(401, { message: `A JSON web token could not be decoded ${KEY_LINE}` })
          : undefined,
    ]);
    failures.push(await refused.app.installationToken(77).catch((error: unknown) => error));

    // GitHub fails a read: the failure is in a call that holds the token.
    const broken = stubGitHub([
      mintToken,
      (url) =>
        url.pathname.includes("/git/trees/")
          ? json(500, { message: `Server error for token ${TOKEN}` })
          : undefined,
    ]);
    failures.push(await broken.app.readTree(REPOSITORY, SHA).catch((error: unknown) => error));
    const token = await broken.app.installationToken(77);
    console.log("minted", token, { token });
    failures.push(token);
  } finally {
    output.restore();
  }

  const [refused, broken] = failures;
  assert.ok(refused instanceof GitHubAppError);
  assert.equal(refused.status, 401);
  assert.ok(broken instanceof GitHubAppError);
  assert.equal(broken.status, 500);
  assert.equal(broken.cause, undefined);
  const printed = [
    ...output.lines,
    ...failures.flatMap((failure) => [
      String(failure),
      JSON.stringify(failure),
      inspect(failure, { depth: 10, showHidden: true }),
      (failure as Error).stack ?? "",
    ]),
  ].join("\n");
  assert.ok(!printed.includes(TOKEN), "no token");
  assert.ok(!printed.includes(KEY_LINE), "no private key");
  assert.ok(output.lines.some((line) => line.includes("[redacted]")));
});

test("a comment that only carries the marker, not written by the App, is never edited", async () => {
  const writes: string[] = [];
  const { app } = stubGitHub([
    mintToken,
    (url, init) => {
      if (url.pathname !== "/repos/acme/support-agent/issues/12/comments") return undefined;
      if (init.method === "POST") {
        writes.push("create");
        return json(201, { id: 3, html_url: "https://github.com/c/3" });
      }
      return json(200, [
        { id: 1, body: "<!-- ratel:before-after -->\nplanted", performed_via_github_app: null },
        {
          id: 2,
          body: "<!-- ratel:other -->\nours",
          performed_via_github_app: { id: 123 },
        },
      ]);
    },
    (url, init) =>
      init.method === "PATCH" &&
      url.pathname.startsWith("/repos/acme/support-agent/issues/comments/")
        ? (writes.push(`update ${url.pathname.split("/").pop()}`),
          json(200, { id: 2, html_url: "https://github.com/c/2" }))
        : undefined,
  ]);

  await app.upsertIssueComment(REPOSITORY, 12, "before-after", "v1");
  await app.upsertIssueComment(REPOSITORY, 12, "other", "v2");

  assert.deepEqual(writes, ["create", "update 2"]);
});

test("a person's installations hold only the repositories they can push to, and one GitHub refuses is left out (A1-1)", async () => {
  const fetchStub = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const response =
      init.method === "POST" && url.pathname === "/login/oauth/access_token"
        ? json(200, { access_token: "ghu_person", token_type: "bearer", scope: "" })
        : url.pathname === "/user/installations"
          ? json(200, {
              total_count: 3,
              installations: [
                { id: 77, account: { login: "acme" } },
                { id: 78, account: { login: "ana" } },
                // SAML SSO refuses this one: it is left out, the others still count.
                { id: 79, account: { login: "sso-org" } },
              ],
            })
          : url.pathname === "/user/installations/77/repositories"
            ? json(200, {
                total_count: 4,
                repositories: [
                  { id: 1, permissions: { admin: false, push: false, pull: true } },
                  { id: 2, permissions: { admin: false, push: true, pull: true } },
                  { id: 3, permissions: { admin: true, push: false, pull: true } },
                  { id: 4 },
                ],
              })
            : url.pathname === "/user/installations/78/repositories"
              ? json(200, { total_count: 0, repositories: [] })
              : url.pathname === "/user/installations/79/repositories"
                ? json(403, { message: "Resource protected by organization SAML enforcement" })
                : json(404, { message: "Not Found" });
    // Octokit's paginate reads the response URL.
    Object.defineProperty(response, "url", { value: url.toString() });
    return response;
  };
  const app = createOctokitGitHubApp({
    appId: "123",
    privateKey: PRIVATE_KEY,
    clientId: "Iv1.client",
    clientSecret: "client-secret",
    fetch: fetchStub as typeof fetch,
  });

  const installations = await app.userInstallations("code");

  assert.deepEqual(installations, [
    { id: 77, account: "acme", repositoryIds: [2, 3] },
    { id: 78, account: "ana", repositoryIds: [] },
  ]);
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** Records what the console and the process streams print until `restore`. */
function captureOutput(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = methods.map((method) => console[method]);
  for (const method of methods) {
    console[method] = (...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === "string" ? arg : inspect(arg))).join(" "));
    };
  }
  const writes = [process.stdout.write, process.stderr.write];
  const record = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  process.stdout.write = record as typeof process.stdout.write;
  process.stderr.write = record as typeof process.stderr.write;
  return {
    lines,
    restore: () => {
      methods.forEach((method, index) => {
        console[method] = saved[index] as (typeof console)[typeof method];
      });
      [process.stdout.write, process.stderr.write] = writes as [
        typeof process.stdout.write,
        typeof process.stderr.write,
      ];
    },
  };
}

test("seals the secret with the repository's public key: the body never holds the value", async () => {
  await sodium.ready;
  const keys = sodium.crypto_box_keypair();
  const value = "rtl_plainCiKey0123456789abcdef";
  let body: { encrypted_value?: string; key_id?: string } | null = null;
  let raw = "";
  const { app } = stubGitHub([
    mintToken,
    (url, init) =>
      init.method !== "PUT" &&
      url.pathname === "/repos/acme/support-agent/actions/secrets/public-key"
        ? json(200, {
            key_id: "kid-1",
            key: sodium.to_base64(keys.publicKey, sodium.base64_variants.ORIGINAL),
          })
        : undefined,
    (url, init) => {
      if (
        init.method !== "PUT" ||
        url.pathname !== "/repos/acme/support-agent/actions/secrets/RATEL_API_KEY"
      )
        return undefined;
      raw = String(init.body);
      body = JSON.parse(raw);
      return new Response(null, { status: 204 });
    },
  ]);

  await app.putRepositorySecret(REPOSITORY, "RATEL_API_KEY", value);

  assert.ok(body);
  assert.equal(raw.includes(value), false);
  const sent = body as { encrypted_value: string; key_id: string };
  assert.equal(sent.key_id, "kid-1");
  const opened = sodium.crypto_box_seal_open(
    sodium.from_base64(sent.encrypted_value, sodium.base64_variants.ORIGINAL),
    keys.publicKey,
    keys.privateKey,
  );
  assert.equal(sodium.to_string(opened), value);
});

test("writes a branch: one tree on the base, one commit, then creates the missing ref", async () => {
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  const record: Route = (url, init) => {
    requests.push({
      method: init.method ?? "GET",
      path: url.pathname,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    return undefined;
  };
  const { app } = stubGitHub([
    mintToken,
    record,
    (url) =>
      url.pathname === `/repos/acme/support-agent/git/commits/${SHA}`
        ? json(200, { sha: SHA, tree: { sha: "t-base" } })
        : undefined,
    (url, init) =>
      init.method === "POST" && url.pathname === "/repos/acme/support-agent/git/trees"
        ? json(201, { sha: "t-new" })
        : undefined,
    (url, init) =>
      init.method === "POST" && url.pathname === "/repos/acme/support-agent/git/commits"
        ? json(201, { sha: "c-new" })
        : undefined,
    (url, init) =>
      init.method === "PATCH" &&
      url.pathname === "/repos/acme/support-agent/git/refs/heads/ratel/setup"
        ? json(422, { message: "Reference does not exist" })
        : undefined,
    (url, init) =>
      init.method === "POST" && url.pathname === "/repos/acme/support-agent/git/refs"
        ? json(201, { ref: "refs/heads/ratel/setup" })
        : undefined,
  ]);

  const result = await app.writeBranch(REPOSITORY, {
    branch: "ratel/setup",
    baseSha: SHA,
    force: false,
    message: "Add the Ratel workflow",
    files: { ".github/workflows/ratel.yml": "name: Ratel\n", ".github/workflows/old.yml": null },
  });

  assert.deepEqual(result, { sha: "c-new" });
  const writes = requests.filter((r) => r.method !== "GET" && !r.path.includes("access_tokens"));
  assert.deepEqual(
    writes.map((r) => `${r.method} ${r.path}`),
    [
      "POST /repos/acme/support-agent/git/trees",
      "POST /repos/acme/support-agent/git/commits",
      "PATCH /repos/acme/support-agent/git/refs/heads/ratel/setup",
      "POST /repos/acme/support-agent/git/refs",
    ],
  );
  assert.deepEqual(writes[0]?.body, {
    base_tree: "t-base",
    tree: [
      {
        path: ".github/workflows/ratel.yml",
        mode: "100644",
        type: "blob",
        content: "name: Ratel\n",
      },
      { path: ".github/workflows/old.yml", mode: "100644", type: "blob", sha: null },
    ],
  });
  assert.deepEqual(writes[1]?.body, {
    message: "Add the Ratel workflow",
    tree: "t-new",
    parents: [SHA],
  });
  assert.deepEqual(writes[3]?.body, { ref: "refs/heads/ratel/setup", sha: "c-new" });
});

test("refuses to write a branch that is not Ratel's, before any call", async () => {
  const { app, calls } = stubGitHub([mintToken]);
  for (const branch of ["main", "ratel/", "feature/ratel/setup"]) {
    await assert.rejects(
      app.writeBranch(REPOSITORY, { branch, baseSha: SHA, force: false, message: "x", files: {} }),
      { name: "GitHubAppError" },
    );
  }
  assert.equal(calls.length, 0);
});

test("does not drop a commit someone pushed: a branch that is not a fast-forward is refused", async () => {
  const { app } = stubGitHub([
    mintToken,
    (url) =>
      url.pathname === `/repos/acme/support-agent/git/commits/${SHA}`
        ? json(200, { sha: SHA, tree: { sha: "t-base" } })
        : undefined,
    (url, init) =>
      init.method === "POST" && url.pathname.endsWith("/git/trees")
        ? json(201, { sha: "t-new" })
        : undefined,
    (url, init) =>
      init.method === "POST" && url.pathname.endsWith("/git/commits")
        ? json(201, { sha: "c-new" })
        : undefined,
    (url, init) =>
      init.method === "PATCH" && url.pathname.endsWith("/git/refs/heads/ratel/setup")
        ? json(422, { message: "Update is not a fast forward" })
        : undefined,
    (url, init) =>
      (init.method ?? "GET") === "GET" && url.pathname.endsWith("/git/ref/heads/ratel/setup")
        ? json(200, { ref: "refs/heads/ratel/setup", object: { sha: "someone-else" } })
        : undefined,
  ]);

  await assert.rejects(
    app.writeBranch(REPOSITORY, {
      branch: "ratel/setup",
      baseSha: SHA,
      force: false,
      message: "x",
      files: { "a.yml": "a" },
    }),
    { name: "GitHubAppError" },
  );
});
