import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { FakeGitHubApp } from "./fake";
import { readCapped } from "./octokit";
import { TarballTooLargeError } from "./port";
import { readTarballFiles } from "./tarball";

const SHA = "a".repeat(40);
const LONG = `web/src/lib/${"deep/".repeat(30)}job.ts`;

test("reads the kept files of a GitHub tarball by their repository path", async () => {
  const app = new FakeGitHubApp().addRepository(1, {
    id: 9,
    fullName: "acme/app",
    defaultBranch: "main",
    private: true,
    branches: { main: SHA },
    commits: {
      [SHA]: {
        "web/src/a.ts": 'export const A = "cluster_intents";\n',
        "web/README.md": "# web\n",
        [LONG]: "export const B = 1;\n",
      },
    },
  });
  const tarball = await app.downloadTarball({ installationId: 1, fullName: "acme/app" }, SHA);
  const files = await readTarballFiles(tarball, {
    keep: (path) => path.endsWith(".ts"),
    maxFileBytes: 1024,
  });
  assert.deepEqual(
    [...files.entries()].sort(),
    [
      [LONG, "export const B = 1;\n"],
      ["web/src/a.ts", 'export const A = "cluster_intents";\n'],
    ].sort(),
  );
});

test("takes a pax header's path and skips a file over the size limit", async () => {
  const pax = paxRecord("path", `top/${"x".repeat(120)}.ts`);
  const tar = Buffer.concat([
    header("top/pax_global_header", pax.length, "g"),
    pad(pax),
    header("top/PaxHeader/x", pax.length, "x"),
    pad(pax),
    header("top/ignored-name.ts", 4, "0"),
    pad(Buffer.from("a=1\n")),
    header("top/big.ts", 3000, "0"),
    pad(Buffer.alloc(3000, 97)),
    Buffer.alloc(1024),
  ]);
  const files = await readTarballFiles(gzipSync(tar), { keep: () => true, maxFileBytes: 2048 });
  assert.deepEqual([...files.entries()], [[`${"x".repeat(120)}.ts`, "a=1\n"]]);
});

test("a capped download returns the bytes under the cap and stops past it", async () => {
  const stream = (sizes: number[], cancelled: string[]) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const size = sizes.shift();
        if (size === undefined) controller.close();
        else controller.enqueue(new Uint8Array(size).fill(1));
      },
      cancel() {
        cancelled.push("cancelled");
      },
    });
  const cancelled: string[] = [];
  const bytes = await readCapped(stream([3, 4], cancelled), 10);
  assert.equal(bytes.byteLength, 7);
  await assert.rejects(readCapped(stream([6, 6], cancelled), 10), TarballTooLargeError);
  assert.deepEqual(cancelled, ["cancelled"]);
});

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 2;
  while (`${length}${body}`.length !== length) length = `${length}${body}`.length;
  return Buffer.from(`${length}${body}`);
}

function pad(body: Buffer): Buffer {
  return Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

function header(path: string, size: number, type: string): Buffer {
  const out = Buffer.alloc(512);
  out.write(path, 0, 100);
  out.write("0000644\0", 100);
  out.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  out.write(type, 156);
  out.write("ustar\u000000", 257);
  return out;
}
