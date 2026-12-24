import assert from "node:assert/strict";
import { test } from "node:test";
import { isDockerfile } from "../../code-agents/domain/paths";
import { type DockerfileFacts, readDockerfile } from "./dockerfile";

const read = (text: string, path = "Dockerfile", files: string[] = [path]): DockerfileFacts =>
  readDockerfile(path, text, new Set(files));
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

test("a source file with the name is no Dockerfile", () => {
  const files = ["Dockerfile", "Dockerfile.web", "web.Dockerfile", "a/dockerfile", "Containerfile"];
  assert.ok(files.every(isDockerfile));
  assert.ok(!["src/dockerfile.ts", "dockerfile.test.ts", "Dockerfile.md"].some(isDockerfile));
});
