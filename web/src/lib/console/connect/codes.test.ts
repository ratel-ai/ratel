import assert from "node:assert/strict";
import { test } from "node:test";
import { API_KEY_NAME_MAX_LEN } from "@/lib/platform/api-keys";
import {
  CONNECT_CODE_PATTERN,
  connectKeyName,
  DEVICE_CODE_PREFIX,
  generateConnectCode,
  generateDeviceCode,
  generateUserCode,
  hashConnectSecret,
  parseConnectCode,
  parseDeviceCode,
  parseUserCode,
} from "./codes";

test("a connect code is RC- and 8 Crockford base32 characters", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i += 1) {
    const code = generateConnectCode();
    assert.match(code, CONNECT_CODE_PATTERN);
    assert.match(code, /^RC-[0-9A-HJKMNP-TV-Z]{8}$/);
    seen.add(code);
  }
  assert.equal(seen.size, 200);
});

test("parsing a connect code forgives case, spaces and look-alike letters", () => {
  assert.equal(parseConnectCode("RC-7K2M9QXA"), "RC-7K2M9QXA");
  assert.equal(parseConnectCode(" rc-7k2m9qxa \n"), "RC-7K2M9QXA");
  // Crockford: I and L read as 1, O as 0.
  assert.equal(parseConnectCode("RC-ILO2M9QX"), "RC-1102M9QX");
  assert.equal(parseConnectCode("RC7K2M9QXA"), "RC-7K2M9QXA");
});

test("a malformed connect code parses to null", () => {
  for (const raw of [
    "",
    "RC-",
    "RC-7K2M9QX",
    "RC-7K2M9QXAB",
    "XX-7K2M9QXA",
    "RC-7K2M9QXU",
    "RC-7K2M 9QXA",
    42,
    null,
    undefined,
    { code: "RC-7K2M9QXA" },
  ]) {
    assert.equal(parseConnectCode(raw), null, String(raw));
  }
});

test("a user code is two groups of four letters without vowels", () => {
  for (let i = 0; i < 100; i += 1) {
    const code = generateUserCode();
    assert.match(code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  }
  assert.equal(parseUserCode("wdjb-mjht"), "WDJB-MJHT");
  assert.equal(parseUserCode("WDJBMJHT"), "WDJB-MJHT");
  assert.equal(parseUserCode(" WDJB MJHT "), "WDJB-MJHT");
  assert.equal(parseUserCode("WDJB-MJHA"), null);
  assert.equal(parseUserCode("WDJB"), null);
  assert.equal(parseUserCode(7), null);
});

test("a device code is long, secret and recognizable", () => {
  const code = generateDeviceCode();
  assert.ok(code.startsWith(DEVICE_CODE_PREFIX));
  assert.ok(code.length >= 40);
  assert.equal(parseDeviceCode(code), code);
  assert.notEqual(generateDeviceCode(), code);
  assert.equal(parseDeviceCode("rcd_short"), null);
  assert.equal(parseDeviceCode(`${code} `), code);
  assert.equal(parseDeviceCode(`${code}!`), null);
  assert.equal(parseDeviceCode(null), null);
});

test("secrets are stored as a SHA-256 hash", () => {
  const hash = hashConnectSecret("RC-7K2M9QXA");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, hashConnectSecret("RC-7K2M9QXA"));
  assert.notEqual(hash, hashConnectSecret("RC-7K2M9QXB"));
});

test("the key is named after the host and the day", () => {
  assert.equal(
    connectKeyName("marcello-mbp", new Date("2026-12-10T14:00:00Z")),
    "ratel connect · marcello-mbp · 2026-12-10",
  );
  assert.equal(
    connectKeyName(null, new Date("2026-12-10T14:00:00Z")),
    "ratel connect · unknown host · 2026-12-10",
  );
  const long = connectKeyName("h".repeat(300), new Date("2026-12-10T14:00:00Z"));
  assert.ok(long.length <= API_KEY_NAME_MAX_LEN, `${long.length}`);
  assert.match(long, /…/);
});
