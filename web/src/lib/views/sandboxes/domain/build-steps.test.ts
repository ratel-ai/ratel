import assert from "node:assert/strict";
import { test } from "node:test";
import { durationText, slowestStep } from "./build-steps";

const FINISHED = `#1 [internal] load build definition from Dockerfile
#1 DONE 0.1s

#5 [base 1/2] FROM docker.io/library/node:24
#5 sha256:9ecb652be573 30.28MB / 30.28MB 24.2s done
#5 DONE 26.0s

#6 [build 1/2] RUN pnpm install
#6 1.204 Progress: resolved 900
#6 DONE 40.5s

#7 [build 2/2] RUN pnpm build
#7 0.512 > next build
`;

test("the slowest step of a stopped build is the one that still ran, with its time until the stop", () => {
  const stopped = `${FINISHED}#7 95.10 Running TypeScript ...\n#7 CANCELED\nERROR: context canceled\n`;
  const slow = slowestStep(stopped, 1200);
  assert.equal(slow?.name, "[build 2/2] RUN pnpm build");
  assert.equal(slow?.ended, false);
  // The steps before it took 66.6 s, so it ran for the rest of the 1200 s.
  assert.equal(Math.round(slow?.seconds ?? 0), 1133);
});

test("a step that ended can be the slowest one", () => {
  assert.deepEqual(slowestStep(FINISHED, 70), {
    name: "[build 1/2] RUN pnpm install",
    seconds: 40.5,
    ended: true,
  });
});

test("steps that run at the same time each count from their own start", () => {
  const output = `#1 [internal] load .dockerignore
#1 DONE 0.0s

#2 [a 1/1] RUN slow
#2 10.0 x
#2 ...

#3 [b 1/1] RUN quick
#3 5.0 y
#3 DONE 6.0s

#2 [a 1/1] RUN slow
#2 90.0 z
`;
  assert.deepEqual(slowestStep(output, 100), {
    name: "[a 1/1] RUN slow",
    seconds: 100,
    ended: false,
  });
});

test("a cached step and an output with no step take no time", () => {
  assert.equal(slowestStep("#4 [base 2/2] RUN x\n#4 CACHED\n", 50), null);
  assert.equal(slowestStep("Cannot connect to the Docker daemon", 50), null);
  assert.equal(slowestStep("", 50), null);
});

test("a download that goes on after its first DONE is not ended, and its name has no digest", () => {
  const output = `#1 [internal] load .dockerignore
#1 DONE 0.0s

#4 [deps 1/2] FROM docker.io/library/node:24-alpine@sha256:deb5d6677935
#4 resolve docker.io/library/node:24-alpine@sha256:deb5d6677935 0.0s done
#4 DONE 0.1s

#4 [deps 1/2] FROM docker.io/library/node:24-alpine@sha256:deb5d6677935
#4 sha256:3bc3d7e8dc92 36.70MB / 56.95MB 20.6s
`;
  assert.deepEqual(slowestStep(output, 60), {
    name: "[deps 1/2] FROM docker.io/library/node:24-alpine",
    seconds: 60,
    ended: false,
  });
});

test("a pull and an export have no stage in their name, and count too", () => {
  const output = `#0 building with "default" instance using docker driver

#1 [internal] load build definition from Dockerfile
#1 DONE 0.1s

#9 FROM docker.io/clickhouse/clickhouse-server:25.8@sha256:0152dd511bef
#9 sha256:d063d250357b 180.04MB / 180.04MB 160.2s done
#9 DONE 168.3s

#19 [deps 7/8] RUN pnpm install
#19 DONE 134.6s
`;
  assert.deepEqual(slowestStep(output, 310), {
    name: "FROM docker.io/clickhouse/clickhouse-server:25.8",
    seconds: 168.3,
    ended: true,
  });
  const exporting = `${output}#31 exporting to image\n#31 exporting layers\n`;
  assert.deepEqual(slowestStep(exporting, 1170)?.name, "exporting to image");
});

test("an output with its start cut names the step that still ran, with no time", () => {
  const cut = "#20 88.1 x\n#20 DONE 90.0s\n\n#21 [build 2/2] RUN pnpm build\n#21 1.0 y\n";
  assert.deepEqual(slowestStep(cut, 1200), {
    name: "[build 2/2] RUN pnpm build",
    seconds: null,
    ended: false,
  });
  assert.equal(slowestStep("#20 DONE 90.0s\n", 1200), null);
});

test("a long step name is cut", () => {
  const slow = slowestStep(`#4 [a 1/1] RUN ${"x".repeat(500)}\n`, 5);
  assert.equal(slow?.name.length, 160);
});

test("a duration reads in minutes and seconds", () => {
  assert.deepEqual([9.4, 60, 843].map(durationText), ["9 s", "1 min", "14 min 3 s"]);
});
