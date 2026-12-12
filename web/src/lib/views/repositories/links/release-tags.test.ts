import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  cachedRead,
  matchReleaseTag,
  type RepositoryTag,
  releaseVersionOf,
  versionOf,
} from "./release-tags";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const tag = (name: string, sha: string = A): RepositoryTag => ({ name, sha });

describe("versionOf", () => {
  test("reads a version with or without a leading v", () => {
    assert.equal(versionOf("1.2.3"), "1.2.3");
    assert.equal(versionOf(" v1.2.3 "), "1.2.3");
    assert.equal(versionOf("V3.11.0"), "3.11.0");
    assert.equal(versionOf("1.2"), "1.2");
    assert.equal(versionOf("1.2.3-rc.1"), "1.2.3-rc.1");
  });

  test("refuses what is not a version", () => {
    assert.equal(versionOf(""), null);
    assert.equal(versionOf("latest"), null);
    assert.equal(versionOf("1"), null);
    assert.equal(versionOf("abc1234"), null);
  });
});

describe("matchReleaseTag: the tag-name variants", () => {
  for (const name of ["v1.2.3", "1.2.3"]) {
    test(`${name} matches 1.2.3 with high confidence`, () => {
      const match = matchReleaseTag("1.2.3", [], [tag("v1.2.2", B), tag(name), tag("1.2.30", C)]);
      assert.deepEqual(match, { sha: A, tag: name, confidence: 0.95 });
    });
  }

  test("v1.2.3-mac, -win, -linux (a platform suffix) match 1.2.3 with high confidence", () => {
    for (const name of ["v1.2.3-mac", "v1.2.3-win", "v1.2.3-linux", "v1.2.3-darwin-arm64"]) {
      assert.deepEqual(matchReleaseTag("1.2.3", [], [tag(name)]), {
        sha: A,
        tag: name,
        confidence: 0.95,
      });
    }
  });

  test("another suffix (a build) matches with less confidence", () => {
    assert.equal(matchReleaseTag("1.2.3", [], [tag("v1.2.3-hotfix")])?.confidence, 0.85);
  });

  test("@scope/pkg@1.2.3 matches the service pkg", () => {
    assert.deepEqual(matchReleaseTag("1.2.3", ["pkg"], [tag("@scope/pkg@1.2.3")]), {
      sha: A,
      tag: "@scope/pkg@1.2.3",
      confidence: 0.95,
    });
  });

  test("Beluga's v3.11.0-mac matches service.version 3.11.0, not v3.10.1-mac", () => {
    const tags = [tag("v3.11.0-mac", A), tag("v3.10.1-mac", B)];
    assert.equal(matchReleaseTag("3.11.0", ["beluga"], tags)?.sha, A);
    assert.equal(matchReleaseTag("3.10.1", ["beluga"], tags)?.sha, B);
  });

  test("app@1.2.3 matches 1.2.3 of the service app with high confidence", () => {
    const match = matchReleaseTag("1.2.3", ["app"], [tag("app@1.2.3")]);
    assert.deepEqual(match, { sha: A, tag: "app@1.2.3", confidence: 0.95 });
  });

  test("app@1.2.3 matches 1.2.3 with less confidence when the service has another name", () => {
    assert.equal(matchReleaseTag("1.2.3", ["web"], [tag("app@1.2.3")])?.confidence, 0.7);
    assert.equal(matchReleaseTag("1.2.3", [], [tag("app@1.2.3")])?.confidence, 0.7);
  });

  test("the service namespace picks a monorepo tag as the service name does", () => {
    const tags = [tag("billing@1.2.3", B), tag("acme@1.2.3", A)];
    assert.deepEqual(matchReleaseTag("1.2.3", ["api", "acme"], tags), {
      sha: A,
      tag: "acme@1.2.3",
      confidence: 0.95,
    });
  });

  test("other prefixes: app-v1.2.3 and app/v1.2.3 of the service app", () => {
    assert.equal(matchReleaseTag("1.2.3", ["App"], [tag("app-v1.2.3")])?.confidence, 0.95);
    assert.equal(matchReleaseTag("1.2.3", ["app"], [tag("app/v1.2.3")])?.confidence, 0.95);
  });

  test("the service's own prefixed tag wins over another package's tag", () => {
    const tags = [tag("core-v1.2.3", B), tag("sdk-ts-v1.2.3", A)];
    assert.equal(matchReleaseTag("1.2.3", ["sdk-ts"], tags)?.sha, A);
  });

  test("an exact tag wins over a suffixed one", () => {
    const tags = [tag("v1.2.3-mac", B), tag("v1.2.3", A)];
    assert.equal(matchReleaseTag("1.2.3", [], tags)?.sha, A);
  });

  test("a version with a v matches a tag without one, and the other way round", () => {
    assert.equal(matchReleaseTag("v1.2.3", [], [tag("1.2.3")])?.sha, A);
  });

  test("a prerelease tag is not the release", () => {
    assert.equal(matchReleaseTag("1.2.3", [], [tag("v1.2.3-rc.1"), tag("v1.2.3-beta")]), null);
    assert.equal(matchReleaseTag("1.2.3-rc.1", [], [tag("v1.2.3-rc.1")])?.confidence, 0.95);
  });

  test("a longer version is not a match", () => {
    assert.equal(
      matchReleaseTag("1.2.3", [], [tag("v1.2.30"), tag("v11.2.3"), tag("v1.2.3.4")]),
      null,
    );
  });

  test("two tags of the same rank on two commits are no match", () => {
    assert.equal(matchReleaseTag("1.2.3", [], [tag("v1.2.3-mac", A), tag("v1.2.3-win", B)]), null);
  });

  test("two tags of the same rank on one commit are a match", () => {
    assert.equal(matchReleaseTag("1.2.3", [], [tag("v1.2.3-mac"), tag("v1.2.3-win")])?.sha, A);
  });

  test("no version, no match", () => {
    assert.equal(matchReleaseTag("latest", [], [tag("latest")]), null);
  });
});

describe("matchReleaseTag: a release inside the version's build metadata (Beluga)", () => {
  test("0.6.2+mac.3.12.0 is the app release 3.12.0 for mac: it matches v3.12.0-mac", () => {
    const match = matchReleaseTag(
      "0.6.2+mac.3.12.0",
      ["beluga"],
      [tag("v3.11.0-mac", A), tag("v3.12.0-mac", B)],
    );
    assert.deepEqual(match, { sha: B, tag: "v3.12.0-mac", confidence: 0.9 });
  });

  test("the whole version still wins when a tag names it", () => {
    const match = matchReleaseTag(
      "0.6.2+mac.3.12.0",
      [],
      [tag("v0.6.2+mac.3.12.0", A), tag("v3.12.0-mac", B)],
    );
    assert.equal(match?.sha, A);
  });

  test("build numbers are not releases, and a different release never matches", () => {
    assert.equal(matchReleaseTag("1.2.3+build.45", [], [tag("v45", A), tag("v1.2.4", B)]), null);
    assert.equal(matchReleaseTag("0.6.2+mac.3.12.0", [], [tag("v3.12.1-mac", A)]), null);
    assert.equal(matchReleaseTag("0.6.2+mac.3.12.0", [], [tag("v3.12.0-rc.1", A)]), null);
  });

  test("the release a version names, for the advice: the embedded one when there is one", () => {
    assert.equal(releaseVersionOf("0.6.2+mac.3.12.0"), "3.12.0");
    assert.equal(releaseVersionOf("v1.4.2"), "1.4.2");
    assert.equal(releaseVersionOf("1.2.3+build.45"), "1.2.3");
    assert.equal(releaseVersionOf("latest"), null);
  });
});

describe("cachedRead", () => {
  test("reads a repository's tags once per time to live, and again after it", async () => {
    let now = 0;
    let calls = 0;
    const tags = cachedRead(
      async (_: number) => {
        calls++;
        return [tag("v1.0.0")];
      },
      { ttlMs: 1000, fallback: [] as RepositoryTag[], now: () => now },
    );
    assert.deepEqual(await tags(1), [tag("v1.0.0")]);
    await tags(1);
    assert.equal(calls, 1);
    await tags(2);
    assert.equal(calls, 2);
    now = 1001;
    await tags(1);
    assert.equal(calls, 3);
  });

  test("keys share a read by keyOf", async () => {
    let calls = 0;
    const commit = cachedRead(
      async (key: { repository: number; sha: string }) => {
        calls++;
        return key.sha;
      },
      { ttlMs: 1000, fallback: null, keyOf: (key) => `${key.repository}:${key.sha}` },
    );
    await commit({ repository: 1, sha: "abc1234" });
    await commit({ repository: 1, sha: "abc1234" });
    await commit({ repository: 2, sha: "abc1234" });
    assert.equal(calls, 2);
  });

  test("a failed read gives no tags and is kept as long", async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const tags = cachedRead(
      async (_: number): Promise<RepositoryTag[]> => {
        calls++;
        throw new Error("GitHub list_tags failed (HTTP 502)");
      },
      { ttlMs: 1000, fallback: [], now: () => 0, onError: (_, error) => errors.push(error) },
    );
    assert.deepEqual(await tags(1), []);
    assert.deepEqual(await tags(1), []);
    assert.equal(calls, 1);
    assert.equal(errors.length, 1);
  });
});
