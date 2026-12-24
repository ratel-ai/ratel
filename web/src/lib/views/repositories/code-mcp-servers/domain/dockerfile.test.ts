import assert from "node:assert/strict";
import { test } from "node:test";
import { isDockerfile } from "../../code-agents/domain/paths";
import { type DockerfileFacts, indexFiles, readDockerfile } from "./dockerfile";

const read = (text: string, path = "Dockerfile", files: string[] = [path]): DockerfileFacts =>
  readDockerfile(path, text, indexFiles(files));
const ports = (text: string) => read(text).stages.map(({ name, port }) => [name, port]);

test("the port of a stage is its ENV PORT, then its EXPOSE, then the one of the stage below", () => {
  assert.deepEqual(
    ports(`
# syntax=docker/dockerfile:1
FROM node:24 AS base
EXPOSE 4000/tcp 9000
FROM base AS build
FROM base AS app
ENV NODE_ENV=production PORT="3000"
from app as Evals
EXPOSE 5000/udp
FROM alpine
`),
    [
      ["base", 4000],
      ["build", 4000],
      ["app", 3000],
      ["evals", 3000],
      [null, null],
    ],
  );
  assert.deepEqual(ports("FROM a\nENV PORT 3001\n"), [[null, 3001]]);
});

test("a port that a variable, a comment or a script holds is not read", () => {
  assert.deepEqual(
    ports(`FROM a
ARG P=1
EXPOSE $P
ENV PORT=\${P}
# EXPOSE 1111
RUN <<EOF
EXPOSE 2222
EOF
RUN echo \\
  # a comment inside
  EXPOSE 3333
`),
    [[null, null]],
  );
  assert.deepEqual(ports("FROM a\nEXPOSE 99999\n"), [[null, null]]);
  assert.deepEqual(ports("not a dockerfile"), []);
});

test("the context is the nearest folder that has each file that the Dockerfile copies", () => {
  const files = ["web/Dockerfile", "web/package.json", "web/src/a.ts", "pnpm-lock.yaml", "LICENSE"];
  const context = (copies: string) => read(`FROM a\n${copies}`, "web/Dockerfile", files).context;
  assert.deepEqual(context("COPY pnpm-lock.yaml ./\nCOPY web/package.json web/"), {
    path: ".",
    certain: true,
  });
  assert.deepEqual(context("COPY package.json src ./"), { path: "web", certain: true });
  assert.deepEqual(context('COPY --chown=a:b ["src/*.ts", "/app/"]'), {
    path: "web",
    certain: true,
  });
  // Each folder has ".", so it proves nothing.
  assert.deepEqual(context("COPY . ."), { path: "web", certain: false });
  assert.deepEqual(context("COPY gone.txt ./"), { path: "web", certain: false });
  // Files of another stage or of the network are no part of the context.
  assert.deepEqual(context("COPY --from=b /x /y\nADD https://x.example/a /a\nCOPY src ./"), {
    path: "web",
    certain: true,
  });
});

test("a wildcard matches in one folder", () => {
  const files = ["a/Dockerfile", "a/package.json", "a/package-lock.json", "a/src/x/y.ts"];
  const certain = (copy: string) => read(`FROM a\n${copy}`, "a/Dockerfile", files).context.certain;
  assert.ok(certain("COPY package*.json ./"));
  assert.ok(certain("COPY ./src/? ./"));
  assert.ok(certain("COPY s*c/ ./"));
  assert.ok(!certain("COPY *.toml ./"));
  assert.ok(!certain("COPY src/*.py ./"));
});

test("a hostile Dockerfile takes little time", () => {
  const name = "a".repeat(200);
  const files = Array.from({ length: 2_000 }, (_, index) => `${name}${index}`);
  const index = indexFiles(files);
  for (const text of [
    `FROM a\n${`COPY ${"*a".repeat(60)}*b /x\n`.repeat(200)}`,
    `FROM a\nCOPY ${"/".repeat(80_000)}x /y`,
    `COPY${" ".repeat(80_000)}\r`,
    "FROM a AS b\n".repeat(40_000),
    "a\\\n".repeat(100_000),
    `FROM a\nENV ${"PORT ".repeat(40_000)}`,
    `FROM a\nCOPY ${"--x ".repeat(40_000)}`,
    `FROM a\nRUN ${"<<".repeat(80_000)}`,
  ]) {
    const start = performance.now();
    readDockerfile("d/Dockerfile", text, index);
    const took = performance.now() - start;
    assert.ok(took < 1_500, `${text.slice(0, 40)} took ${took} ms`);
  }
});

test("a long source takes little time in each of many Dockerfiles", () => {
  const index = indexFiles(
    Array.from({ length: 1_990 }, (_, at) => String.fromCodePoint(1_000 + at)),
  );
  const wide = `FROM a\nCOPY ?${"*".repeat(180_000)}x /x`;
  const many = `FROM a\n${`COPY ?${"*".repeat(900)}x /x\n`.repeat(200)}`;
  const deep = `FROM a\nCOPY ${"a/".repeat(90_000)}x /x`;
  const start = performance.now();
  for (let file = 0; file < 200; file++) {
    readDockerfile(`${file}/Dockerfile`, [wide, many, deep][file % 3] ?? "", index);
  }
  assert.ok(performance.now() - start < 4_000, `${performance.now() - start} ms`);
});

test("the wildcards of all Dockerfiles share one budget", () => {
  const name = "a".repeat(200);
  const index = indexFiles([
    ...Array.from({ length: 1_998 }, (_, at) => `${name}${at}`),
    `${"a".repeat(100)}b`,
  ]);
  const text = `FROM a\n${`COPY *${"a".repeat(100)}b /x\n`.repeat(199)}COPY nothere /x`;
  const start = performance.now();
  for (let file = 0; file < 200; file++) readDockerfile(`${file}/Dockerfile`, text, index);
  assert.ok(performance.now() - start < 3_000);
  assert.ok(!readDockerfile("Dockerfile", "FROM a\nCOPY a* /x", index).context.certain);
});

test("a source file with the name is no Dockerfile", () => {
  const files = ["Dockerfile", "Dockerfile.web", "web.Dockerfile", "a/dockerfile", "Containerfile"];
  assert.ok(files.every(isDockerfile));
  assert.ok(!["src/dockerfile.ts", "dockerfile.test.ts", "Dockerfile.md"].some(isDockerfile));
});
