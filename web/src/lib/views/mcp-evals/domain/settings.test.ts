import assert from "node:assert/strict";
import { test } from "node:test";
import { profileSchema } from "./profile";
import {
  type CodeFacts,
  codeSettings,
  defaultProfile,
  dockerfileRead,
  profileOf,
  withCodeSettings,
} from "./settings";

const facts = (over: Partial<CodeFacts> = {}): CodeFacts => ({
  transports: ["http"],
  dockerfilePath: "web/Dockerfile",
  container: {
    dockerfiles: [
      {
        path: "web/Dockerfile",
        stages: [
          { name: "build", port: null },
          { name: "evals", port: 3000 },
          { name: "demo", port: null },
        ],
        context: { path: ".", certain: true },
      },
      {
        path: "tools/Dockerfile",
        stages: [{ name: null, port: 9000 }],
        context: { path: "tools", certain: false },
      },
    ],
    endpoint: { path: "/api/mcp", file: "web/app/api/mcp/route.ts", certain: true },
  },
  ...over,
});

test("the settings come from the code: the evals stage, its port, its context and the route", () => {
  const profile = defaultProfile(facts());
  const { dockerfile, buildTarget, buildContext, port, path } = profile;
  assert.deepEqual(
    { dockerfile, buildTarget, buildContext, port, path },
    {
      dockerfile: "web/Dockerfile",
      buildTarget: "evals",
      buildContext: ".",
      port: 3000,
      path: "/api/mcp",
    },
  );
  const settings = codeSettings(facts());
  assert.ok(Object.values(settings).every(({ certain }) => certain));
  assert.match(settings.path.from, /web\/app\/api\/mcp\/route\.ts/);
});

test("a value that the code does not show is a guess, and says so", () => {
  const bare = codeSettings(facts({ container: null }));
  assert.deepEqual([bare.port.value, bare.port.certain], [8080, false]);
  assert.deepEqual([bare.path.value, bare.path.certain], ["/mcp", false]);
  assert.deepEqual([bare.buildContext.value, bare.buildContext.certain], [null, false]);
  assert.match(bare.port.from, /^A guess/);
  // With several stages and none for evals, the last one is what Docker builds, not what we know.
  const container = facts().container;
  assert.ok(container);
  const [web, ...rest] = container.dockerfiles;
  const last = codeSettings(
    facts({
      container: {
        ...container,
        dockerfiles: [
          { ...web, stages: web.stages.filter(({ name }) => name !== "evals") },
          ...rest,
        ],
      },
    }),
  );
  assert.deepEqual([last.buildTarget.value, last.buildTarget.certain], [null, false]);
  assert.match(last.buildTarget.from, /demo/);
});

test("a Dockerfile that Ratel did not read says so, and never that it has one stage", () => {
  const unread = facts({ container: null });
  const { buildTarget, port } = codeSettings(unread);
  assert.equal(buildTarget.certain, false);
  assert.equal(buildTarget.from, "Ratel did not read this Dockerfile yet.");
  assert.match(port.from, /did not read this Dockerfile yet/);
  assert.equal(dockerfileRead(unread, "web/Dockerfile"), false);
  assert.equal(dockerfileRead(unread, null), true);

  const one = codeSettings(facts(), { dockerfile: "tools/Dockerfile", buildTarget: null });
  assert.equal(one.buildTarget.from, "The Dockerfile has one stage.");
  assert.equal(dockerfileRead(facts(), "tools/Dockerfile"), true);
});

test("a stdio server has no port and no path to guess", () => {
  const profile = defaultProfile(facts({ transports: ["stdio"], container: null }));
  assert.equal(profile.transport, "stdio");
});

test("a new Dockerfile or stage brings its own values, and keeps what a person set", () => {
  const before = defaultProfile(facts());
  const moved = withCodeSettings(before, { dockerfile: "tools/Dockerfile" }, facts());
  assert.deepEqual(
    [moved.buildTarget, moved.buildContext, moved.port, moved.path],
    [null, "tools", 9000, "/api/mcp"],
  );
  const own = { ...before, port: 4000 };
  assert.equal(withCodeSettings(own, { dockerfile: "tools/Dockerfile" }, facts()).port, 4000);
  const both = { dockerfile: "tools/Dockerfile", port: 5000, buildContext: "." };
  const asked = withCodeSettings(before, both, facts());
  assert.deepEqual([asked.port, asked.buildContext], [5000, "."]);
  // A change of another field moves nothing.
  assert.deepEqual(withCodeSettings(own, { env: { A: "1" } }, facts()), {
    ...own,
    env: { A: "1" },
  });
});

test("a profile from before the choice of a Dockerfile takes the found one", () => {
  const old = { transport: "http", port: 8080, path: "/mcp" } as never;
  const profile = profileOf(facts({ container: null }), old);
  assert.equal(profile.dockerfile, "web/Dockerfile");
  // Its empty context is no choice of a person, so a new Dockerfile brings its own.
  const moved = withCodeSettings(profile, { dockerfile: "tools/Dockerfile" }, facts());
  assert.equal(moved.buildContext, "tools");
});

test("a Dockerfile and a stage take the checks of the build context", () => {
  const parse = (over: object) => profileSchema.safeParse({ transport: "http", ...over }).success;
  assert.ok(parse({ dockerfile: "web/Dockerfile.evals", buildTarget: "evals" }));
  for (const dockerfile of [
    "/etc/passwd",
    "../Dockerfile",
    "a/../../x",
    "a\nb",
    "-f",
    "a/-x",
    "",
  ]) {
    assert.ok(!parse({ dockerfile }), dockerfile);
  }
  for (const buildTarget of ["-x", "a b", "a;b", "$(x)", ""]) {
    assert.ok(!parse({ buildTarget }), buildTarget);
  }
});
