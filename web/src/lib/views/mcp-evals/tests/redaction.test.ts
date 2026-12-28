import assert from "node:assert/strict";
import { test } from "node:test";
import { redactionOf } from "../server/redaction";

test("a log that a cut starts inside a secret shows no part of the secret", () => {
  const secret = "rtl_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH";
  const redaction = redactionOf([secret]);
  const line = `GET /api/mcp authorization=${secret} encoded=${encodeURIComponent(`${secret}%`)} 200\n`;
  const log = line.repeat(20);
  for (let start = 0; start < line.length; start++) {
    const shown = redaction.cut(log.slice(start));
    for (let at = 0; at + 6 <= secret.length; at++) {
      assert.ok(!shown.includes(secret.slice(at, at + 6)), `cut at ${start}`);
    }
    assert.match(shown, /200\n$/);
  }
  // With no secret, a cut takes nothing away.
  assert.equal(redactionOf([]).cut("ab"), "ab");
});

test("a cut holds when one secret is inside another one", () => {
  const url = "postgres://root:root@db.internal/app-9f3k";
  const hex = Buffer.from(url).toString("hex");
  const redaction = redactionOf(["root", url, `${"demo".repeat(9)}Zx81Qw`, "demo"]);
  for (const secret of [url, hex, `${"demo".repeat(9)}Zx81Qw`]) {
    for (let start = 0; start < secret.length; start++) {
      const shown = redaction.cut(`${secret.slice(start)} ${"-".repeat(200)} ${secret} end`);
      assert.match(shown, /^-* \[redacted\] end$/, `cut at ${start}`);
    }
  }
});
