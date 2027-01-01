import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS, PII_TYPES, type PiiType } from "@/lib/ingest/pii/catalogue";
import { createCollector } from "@/lib/ingest/pii/collect";
import { detectSegment, findWithRule, ruleNeedsContext } from "@/lib/ingest/pii/detect-rules";
import { policyOf } from "@/lib/ingest/pii/presets";
import { redactText } from "@/lib/ingest/pii/redact";
import {
  aba,
  base58check,
  belgianNn,
  blake2b,
  bsn,
  card,
  chinaId,
  cnpj,
  codiceFiscale,
  cpf,
  dni,
  ean13,
  hetu,
  iban,
  maestroOnly,
  nanoChecksum,
  nhs,
  nie,
  nifPt,
  nir,
  nric,
  personnummer,
  pesel,
  rrn,
  rut,
  steuerId,
  tckn,
  tfn,
  verhoeff,
  vin,
} from "@/lib/ingest/pii/rules/checksums";
import { fieldName, fieldNameType, fieldType } from "@/lib/ingest/pii/rules/field-names";
import { PII_RULES } from "@/lib/ingest/pii/rules/index";
import type { PiiPolicy, Scope, Segment } from "@/lib/ingest/pii/types";

const ruleOf = (id: string) => {
  const found = PII_RULES.find((each) => each.id === id);
  assert.ok(found, `no rule ${id}`);
  return found;
};

/** Made of parts, so that no scanner reads a sample as a leaked key. */
const fake = (...parts: string[]) => parts.join("");
const A = (n: number, ch = "a") => ch.repeat(n);

/** A sample, or a sample and the part of it that is the value. */
type Sample = string | readonly [text: string, value: string];

/** What each rule must find, and what it must leave. Found without its context words. */
const SAMPLES: Record<string, { pos: Sample[]; neg: string[] }> = {
  NAME_INTRO: {
    pos: [
      ["my name is Ana Rios", "Ana Rios"],
      ["me llamo Lucía", "Lucía"],
      ["ich heiße Jonas Weber", "Jonas Weber"],
    ],
    neg: ["call me back", "my name is not important", "I am Ana Rios"],
  },
  EMAIL: {
    pos: ["anna.rossi+test@example.co.uk", "a@b.io"],
    neg: ["not an email @ all", "user@localhost"],
  },
  PHONE_E164: {
    pos: [
      "+90 532 123 45 67",
      "+1 (415) 555-2671",
      "+442071838750",
      "+39 06 1234 5678",
      ["Tel.+34 912 345 678", "+34 912 345 678"],
    ],
    neg: ["+1", "1+2345678"],
  },
  EMAIL_ENCODED: { pos: ["ana.rios%40example.com"], neg: ["50%40off", "a%40b"] },
  PHONE_00: { pos: ["0034 612 345 678", "0049-151-23456789"], neg: ["0034612345678", "00 12"] },
  PHONE_NANP: {
    pos: ["(415) 555-2671", "415-555-2671", "415.555.2671"],
    neg: ["2026-12-03", "1234567890"],
  },
  PHONE_LOCAL: {
    pos: ["0532 123 45 67", "06 12 34 56 78", "(020) 7183 8750"],
    neg: ["12 34", "2026", "2024-01-15", "15.01.2024", "started 2024-01-15 10:30:00"],
  },
  CREDIT_CARD: {
    pos: [
      "4111 1111 1111 1111",
      "5555-5555-5555-4444",
      ["card 378282246310005", "378282246310005"],
      ["card 6011111111111117", "6011111111111117"],
      "4111.1111.1111.1111",
      "3782.822463.10005",
    ],
    neg: [
      "4111 1111 1111 1112",
      "1234567890123456",
      "0000000000000000",
      "1764756930123",
      "6011111111111117",
      "4111.111111111111",
    ],
  },
  CARD_CVV: { pos: ["123", "4521"], neg: ["12", "12345"] },
  CARD_EXPIRY: { pos: ["08/27", "08 / 2027", "12-29"], neg: ["13/27", "08/27/2026"] },
  IBAN: {
    pos: [
      "GB82 WEST 1234 5698 7654 32",
      "DE89370400440532013000",
      "TR330006100519786457841326",
      "IT60X0542811101000000123456",
    ],
    neg: ["GB82 WEST 1234 5698 7654 33", "XX00123456789012"],
  },
  US_ROUTING: { pos: ["021000021"], neg: ["021000022"] },
  ACCOUNT_AFTER_ROUTING: {
    pos: [
      ["Routing 021000021, account 000123456789", "000123456789"],
      ["routing number: 021000021 acct no. 1234-5678", "1234-5678"],
    ],
    neg: ["account 000123456789", "Routing 021000021, amount 000123456789"],
  },
  BANK_ACCOUNT: { pos: ["12345678", "12-34-56 12345678"], neg: ["12345"] },
  SWIFT_BIC: { pos: ["DEUTDEFF", "DEUTDEFF500"], neg: ["DEUTDEF"] },
  BTC_ADDRESS: {
    pos: ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"],
    // The last one has the shape and not the check: an id, not an address.
    neg: ["1A1zP1eP5", "3b1c44298fc1c149afbf4c8996fb9242", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"],
  },
  NANO_ADDRESS: {
    pos: [
      "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3",
      "xrb_1111111111111111111111111111111111111111111111111111hifc8npp",
    ],
    // One character short, an `l`, which the alphabet leaves out, and the shape with a wrong check.
    neg: [
      "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr",
      "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohl",
      "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr1",
    ],
  },
  ETH_ADDRESS: { pos: ["0x52908400098527886E0F7030069857D2E4169EE7"], neg: ["0x1234"] },
  IPV4: {
    pos: ["192.168.1.10", "8.8.8.8", ["http://203.0.113.9/health", "203.0.113.9"]],
    neg: ["999.1.1.1", "1.2.3.4.5", "01.02.03.04", "Chrome/137.0.0.0"],
  },
  IPV6: {
    pos: ["2001:0db8:85a3:0000:0000:8a2e:0370:7334", "2001:db8::8a2e:370:7334", "::1"],
    neg: ["12:34:56", "10:15:30:45"],
  },
  MAC_ADDRESS: { pos: ["00:1A:2B:3C:4D:5E", "00-1a-2b-3c-4d-5e"], neg: ["00:1A:2B:3C:4D"] },
  GEO_COORDINATES: { pos: ["41.008240, 28.978359", "-33.868820,151.209296"], neg: ["1.5, 2.5"] },
  GEO_LABELLED: {
    pos: [
      ["lat 41.008240, lon 28.978359", "41.008240, lon 28.978359"],
      ["latitude: -33.86882 longitude: 151.20929", "-33.86882 longitude: 151.20929"],
    ],
    neg: ["lat 41, lon 28", "flat 41.008240, lon 28.978359"],
  },
  US_SSN: {
    pos: ["536-90-4399"],
    neg: ["000-12-3456", "666-12-3456", "912-34-5678", "123-45-6789"],
  },
  US_ITIN: { pos: ["912-70-1234"], neg: ["912-34-5678"] },
  UK_NINO: { pos: ["AB123456C", "AB 12 34 56 C"], neg: ["GB123456C", "DA123456C"] },
  UK_NHS: { pos: ["943 476 5919"], neg: ["943 476 5918"] },
  DE_TAX_ID: { pos: ["86095742719", "65929970489"], neg: ["86095742710"] },
  IT_FISCAL_CODE: { pos: ["RSSMRA85T10A562S"], neg: ["RSSMRA85T10A562X"] },
  ES_DNI: { pos: ["12345678Z"], neg: ["12345678A"] },
  ES_NIE: { pos: ["X1234567L"], neg: ["X1234567A"] },
  FR_NIR: { pos: ["1 84 12 76 451 089 46"], neg: ["1 84 12 76 451 089 47"] },
  NL_BSN: { pos: ["111222333"], neg: ["111222334"] },
  BE_NATIONAL_NUMBER: { pos: ["85.07.30-033.28"], neg: ["85.07.30-033.29"] },
  PL_PESEL: { pos: ["44051401359"], neg: ["44051401358"] },
  SE_PERSONNUMMER: {
    pos: ["811228-9874", "19811228-9874", "811288-9871"],
    neg: ["811228-9875", "123456-7897"],
  },
  FI_HETU: { pos: ["131052-308T"], neg: ["131052-308U"] },
  CH_AHV: { pos: ["756.9217.0769.85"], neg: ["756.9217.0769.84"] },
  PT_NIF: { pos: ["123456789"], neg: ["123456788"] },
  TR_TCKN: { pos: ["10000000146"], neg: ["10000000147", "12345678901"] },
  IN_AADHAAR: { pos: ["2341 2341 2346"], neg: ["2341 2341 2347"] },
  IN_PAN: { pos: ["ABCPE1234F"], neg: ["ABCDE12345"] },
  BR_CPF: { pos: ["529.982.247-25"], neg: ["529.982.247-26", "111.111.111-11"] },
  BR_CNPJ: {
    pos: ["11.222.333/0001-81", "12.ABC.345/01DE-35"],
    neg: ["11.222.333/0001-82", "12.ABC.345/01DE-36", "12.ABC.345/01DE-3F"],
  },
  CA_SIN: { pos: ["046 454 286"], neg: ["046 454 287"] },
  AU_TFN: { pos: ["123 456 782"], neg: ["123 456 783"] },
  SG_NRIC: { pos: ["S1234567D"], neg: ["S1234567A"] },
  KR_RRN: { pos: ["900101-1234568"], neg: ["900101-1234560"] },
  CN_RESIDENT_ID: { pos: ["11010519491231002X"], neg: ["110105194912310021"] },
  ZA_ID: { pos: ["8001015009087"], neg: ["8001015009088"] },
  CL_RUT: { pos: ["12.345.678-5"], neg: ["12.345.678-6"] },
  MX_CURP: { pos: ["GOMC850612HDFRRL09"], neg: ["GOMC851312HDFRRL09"] },
  PASSPORT_MRZ: {
    pos: [
      "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10",
    ],
    neg: ["P<UTOERIKSSON"],
  },
  PASSPORT_NUMBER: { pos: ["L898902C3", "U12345678"], neg: ["ABCDEFGH", "12345"] },
  DRIVER_LICENSE: { pos: ["D1234567", "MORGA753116SM9IJ"], neg: ["ABCDEFG"] },
  DRIVER_LICENSE_ID: {
    pos: [
      ["Driver ID: D1234567", "D1234567"],
      ["Drivers lic. D1234567", "D1234567"],
      ["driver's id number: AB123456", "AB123456"],
    ],
    neg: ["Driver ID: DRV-204", "driver id missing for D1234567", "Driver ID: 1234567"],
  },
  DATE_OF_BIRTH: { pos: ["1985-12-10", "10.12.1985", "12/10/85"], neg: ["1985-12", "10.12"] },
  DATE_OF_BIRTH_TEXT: {
    pos: [
      "10 December 1985",
      "December 10, 1985",
      "10 de diciembre de 1985",
      "10. Dezember 1985",
      "1er août 1990",
      "3 mar 2001",
    ],
    neg: ["December 1985", "10 Decembers 1985", "10 widgets 1985"],
  },
  US_SSN_COMPACT: { pos: ["536904399", "536 90 4399"], neg: ["000904399", "123456789"] },
  PASSWORD_PHRASE: {
    pos: [
      ["The password is hunter2!", "hunter2!"],
      ["la contraseña es Tr0ub4dor&3. Gracias", "Tr0ub4dor&3"],
      ['password is "S3cret-Value"', "S3cret-Value"],
    ],
    neg: ["The password is incorrect", "password is required.", "the password is 12 characters"],
  },
  IMEI: { pos: ["490154203237518"], neg: ["490154203237519"] },
  VIN: { pos: ["1HGCM82633A004352"], neg: ["1HGCM82633A004353"] },
  AWS_ACCESS_KEY_ID: { pos: [fake("AKIA", "IOSFODNN7EXAMPLE")], neg: ["AKIA123"] },
  AWS_SECRET_ACCESS_KEY: {
    pos: [fake("wJalrXUtnFEMI/K7MDENG/", "bPxRfiCYEXAMPLEKEY")],
    neg: [A(40)],
  },
  GCP_API_KEY: { pos: [fake("AIza", A(35, "B"))], neg: [fake("AIza", A(10, "B"))] },
  GCP_OAUTH: { pos: [fake("GOCSPX-", A(28)), fake("ya29.", A(40))], neg: ["GOCSPX-short"] },
  PAYMENTS_KEY: {
    pos: [
      fake("sk_", "live_", A(24, "4")),
      fake("rk_", "test_", A(24, "x")),
      fake("whsec_", A(32)),
    ],
    neg: [fake("pk_", "live_", A(24))],
  },
  OPENAI: {
    pos: [fake("sk-", "proj-", A(48)), fake("sk-", A(20, "A"), "T3BlbkFJ", A(20, "B"))],
    neg: ["sk-short"],
  },
  ANTHROPIC: { pos: [fake("sk-", "ant-", "api03-", A(93))], neg: ["sk-ant-x"] },
  GITHUB: { pos: [fake("ghp_", A(36)), fake("github_pat_", A(82))], neg: ["ghp_short"] },
  GITLAB: { pos: [fake("glpat-", A(20))], neg: ["glpat-x"] },
  SLACK: {
    pos: [
      fake("xoxb-", "123456789012-", "1234567890123-", A(24)),
      fake("https://hooks.slack.com/services/", "T00000000/B00000000/", A(24, "X")),
    ],
    neg: ["xoxb-1"],
  },
  SENDGRID: { pos: [fake("SG.", A(22), ".", A(43))], neg: ["SG.x.y"] },
  TWILIO: { pos: [fake("SK", A(32, "0"))], neg: ["SK123"] },
  NPM: { pos: [fake("npm_", A(36))], neg: ["npm_x"] },
  PYPI: { pos: [fake("pypi-", "AgEIcHlwaS5vcmc", A(60))], neg: ["pypi-x"] },
  HUGGINGFACE: { pos: [fake("hf_", A(34))], neg: ["hf_x"] },
  AI_PROVIDERS: {
    pos: [
      fake("gsk_", A(52)),
      fake("pplx-", A(48)),
      fake("sk-", "or-v1-", A(64, "a")),
      fake("sk-lf-", "00000000-0000-0000-0000-000000000000"),
    ],
    neg: ["gsk_x", "fc-123"],
  },
  SAAS: {
    pos: [
      fake("lin_api_", A(40)),
      fake("dapi", A(32, "a")),
      fake("PMAK-", A(24, "a"), "-", A(34, "b")),
      fake("rtl_", A(32)),
    ],
    neg: ["secret_x", "rtl_x"],
  },
  MORE_PREFIXES: {
    pos: [
      fake("glsa_", A(32), "_", A(8, "f")),
      fake("pul-", A(40, "a")),
      fake("HRKU-AA", A(58)),
      fake("xapp-", "1-A0B1C2-123-", A(20)),
    ],
    neg: ["glsa_x", "pul-123"],
  },
  TELEGRAM_BOT: { pos: [fake("123456789:", "AA", A(33))], neg: ["123456789:AAx"] },
  JWT: {
    pos: [fake("eyJ", "hbGciOiJIUzI1NiJ9", ".eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0", ".", A(43))],
    neg: ["eyJhbGciOiJIUzI1NiJ9"],
  },
  BEARER: {
    pos: [[fake("Bearer ", A(20, "z"), "0123456789"), fake(A(20, "z"), "0123456789")]],
    neg: ["Bearer token", "Token verification_in_progress_now"],
  },
  PRIVATE_KEY: {
    pos: [
      fake(
        "-----BEGIN RSA ",
        "PRIVATE KEY-----\n",
        A(64, "M"),
        "\n-----END RSA ",
        "PRIVATE KEY-----",
      ),
    ],
    neg: ["-----BEGIN PUBLIC KEY-----"],
  },
  URL_CREDENTIALS: {
    pos: [[fake("postgres://app:", "s3cr3tPass", "@db.internal:5432"), "s3cr3tPass"]],
    neg: ["https://example.com/a:b@c"],
  },
  ASSIGNMENT: {
    pos: [
      [fake("api_key=", "9f8a7b6c5d4e3f2a1b0c"), "9f8a7b6c5d4e3f2a1b0c"],
      [fake('password": "', "Tr0ub4dor&3xx", '"'), "Tr0ub4dor&3xx"],
      [fake('\\"access_token\\":\\"', "abcDEF123456", '\\"'), "abcDEF123456"],
      [fake("password: '", "correct horse battery", "'"), "correct horse battery"],
      // A value that only starts like a mask is still a value.
      [fake("password=", "[A]hunter2hunter2"), "[A]hunter2hunter2"],
      [fake('password": "', "[X]Tr0ub4dor3", '"'), "[X]Tr0ub4dor3"],
    ],
    neg: [
      "token count: 12",
      "password=[SECRET]",
      "password=[EMAIL_3c374c43] next",
      'password": "[SECRET]"',
      "password: '[SECRET]'",
      "password: required",
      "max_tokens: 4096",
      "token_count=128000",
      "The password policy requires 12 characters.",
    ],
  },
};

const LOOSE = { strict: false };
const found = (id: string, text: string) => {
  const rule = PII_RULES.find((candidate) => candidate.id === id);
  assert.ok(rule, `no rule ${id}`);
  return findWithRule(rule, { text, key: null }, LOOSE, { ignoreContext: true }).map((finding) =>
    text.slice(finding.start, finding.end),
  );
};

test("every rule has samples, and every sample has a rule", () => {
  assert.deepEqual(PII_RULES.map((rule) => rule.id).sort(), Object.keys(SAMPLES).sort());
  assert.equal(new Set(PII_RULES.map((rule) => rule.id)).size, PII_RULES.length);
});

for (const [id, { pos, neg }] of Object.entries(SAMPLES)) {
  test(`${id}: finds its samples whole, and leaves what only looks like one`, () => {
    for (const sample of pos) {
      const [text, value] = typeof sample === "string" ? [sample, sample] : sample;
      assert.deepEqual(found(id, `x ${text} y`), [value], text);
    }
    for (const text of neg) assert.deepEqual(found(id, `x ${text} y`), [], text);
  });
}

test("a rule that needs context has words, and finds nothing without them", () => {
  for (const rule of PII_RULES) {
    if (rule.needs) assert.ok(rule.context?.length, rule.id);
    if (rule.context) assert.ok(rule.needs, rule.id);
    if (!ruleNeedsContext(rule, false)) continue;
    const sample = SAMPLES[rule.id].pos[0];
    const text = typeof sample === "string" ? sample : sample[0];
    assert.deepEqual(findWithRule(rule, { text: `x ${text} y`, key: null }, LOOSE), [], rule.id);
  }
});

const all = (strict: boolean): PiiPolicy => ({
  types: new Set(PII_TYPE_IDS),
  strict,
  style: "label",
  salt: "s",
});
const segmentOf = (text: string, over: Partial<Segment> = {}): Segment => ({
  text,
  key: null,
  scope: null,
  topLevel: false,
  numeric: false,
  identity: false,
  ...over,
});
const typesIn = (text: string, policy = all(false), over: Partial<Segment> = {}) =>
  detectSegment(segmentOf(text, over), policy).map((finding) => finding.type);

test("context: a word near the value, or the name of its field", () => {
  assert.deepEqual(typesIn("my CVV is 123"), ["CARD_CVV"]);
  assert.deepEqual(typesIn("room 123"), []);
  assert.deepEqual(typesIn("123", all(false), { key: "cvv" }).includes("CARD_CVV"), true);
  assert.deepEqual(typesIn("PESEL: 44051401359"), ["PL_PESEL"]);
  assert.deepEqual(typesIn("order 44051401359"), []);
  // A context word is a whole word: "span" does not hold "pan".
  assert.deepEqual(typesIn("span ABCPE1234F"), []);
  assert.deepEqual(typesIn("PAN ABCPE1234F"), ["IN_PAN"]);
  assert.deepEqual(typesIn("sin datos 046 454 286"), []);
  assert.deepEqual(typesIn("nació el 10.12.1985").includes("DATE_OF_BIRTH"), false);
  assert.deepEqual(typesIn("fecha de nacimiento 10.12.1985"), ["DATE_OF_BIRTH"]);
  assert.deepEqual(typesIn("teléfono 612 345 678"), ["PHONE"]);
});

test("strict: a digit-only ID counts on its check digit, a value with no shape still needs words", () => {
  assert.deepEqual(typesIn("order 44051401359", all(true)).includes("PL_PESEL"), true);
  assert.deepEqual(typesIn("room 123", all(true)), []);
});

test("a team mailbox is an email like any other", () => {
  assert.deepEqual(typesIn("write to support@example.com"), ["EMAIL"]);
  assert.deepEqual(typesIn("reply to no-reply@example.com or info@example.org"), [
    "EMAIL",
    "EMAIL",
  ]);
});

/** Telemetry that holds no personal data: every finding here is a false match. */
const BENIGN = [
  "trace_id=4bf92f3577b34da6a3ce929d0e0e4736 span_id=00f067aa0ba902b7",
  "request 550e8400-e29b-41d4-a716-446655440000 took 1234.56 ms at 2026-12-03T10:15:30.123Z",
  "startTimeUnixNano 1751800000000000000 endTimeUnixNano 1751800001200000000",
  "unix 1764756930 ms 1764756930123 order 100234567 invoice 20261203001 sku 4006381333931",
  "tokens in 12000 out 1800 cost 0.004512 model claude-sonnet-4-6 version 1.2.3.4 v10.28.2",
  "The meeting is at 10:15:30 in room 12-345-6789 on 12/03/2026, call ext. 4521",
  "sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "price 4111.11 total 1234567890123456 units, ratio 41.5, 28.9 and coordinates unknown",
  "git commit 0d09a16d5f4cb8e0 on branch feat/budget; max_tokens: 4096; token_count=128000",
  "The password policy requires 12 characters. Reset your token in Settings.",
  "id 12345678901 ref 98765432109 batch 123456789 code 987654321 qty 10000000146",
  "tool search_capabilities returned 12 results; skill get_skill_content; mcp server github",
  '{"type":"object","properties":{"email":{"type":"string"},"password":{"type":"string"}},"required":["email"]}',
  '{"name":"search_orders","description":"Search orders by customer","input_tokens":1200}',
].join("\n");

test("benign telemetry text: no finding outside Strict", () => {
  const findings = detectSegment(segmentOf(BENIGN), all(false)).map(
    (finding) => `${finding.rule}:${BENIGN.slice(finding.start, finding.end)}`,
  );
  assert.deepEqual(findings, []);
});

test("the rules stay fast on text built to make a pattern work hard", () => {
  const big =
    `${"a".repeat(63)}@${"9".repeat(40)} +${"1 ".repeat(30)}${"AB12 ".repeat(20)}${"sk-".repeat(20)}${":".repeat(40)} `.repeat(
      600,
    );
  const start = performance.now();
  detectSegment(segmentOf(big), all(true));
  const ms = performance.now() - start;
  assert.ok(ms < 1500, `${big.length} characters took ${Math.round(ms)} ms`);
});

test("no rule reads a long run of one shape again from each character", () => {
  // A digit and an email first, so that no rule skips the text.
  const units = ["-", "A-", "1-", "A", "1 ", "a.", "a@", ":", "+1 ", "AB12 ", "sk-", "a_", "//a"];
  for (const unit of units) {
    const text = `1 a@b.co ${unit.repeat(Math.ceil(60_000 / unit.length))} 1`;
    for (const rule of PII_RULES) {
      const start = performance.now();
      findWithRule(rule, { text, key: null }, { strict: true }, { ignoreContext: true });
      const ms = performance.now() - start;
      assert.ok(ms < 1000, `${rule.id} took ${Math.round(ms)} ms on ${JSON.stringify(unit)}`);
    }
  }
});

test("field names: one form for every spelling, read by the ending", () => {
  assert.equal(fieldName("fullName"), "full_name");
  assert.equal(fieldName("user.full-name"), "full_name");
  assert.equal(fieldName("addressLine2"), "address_line");
  assert.equal(fieldName("accessToken"), "access_token");
  const types: [string, PiiType | null][] = [
    ["email", "EMAIL"],
    ["customerEmail", "EMAIL"],
    ["phone_number", "PHONE"],
    ["first_name", "PERSON_NAME"],
    ["lastName", "PERSON_NAME"],
    ["billing_address", "ADDRESS"],
    ["postalCode", "POSTAL_CODE"],
    ["city", "CITY"],
    ["accessToken", "SECRET"],
    ["api-key", "SECRET"],
    ["ip_address", "IP_ADDRESS"],
    ["mac_address", null],
    ["repo_full_name", null],
    ["modelDisplayName", null],
    // A thing has these as often as a person: the record around them decides, not the name alone.
    ["display_name", null],
    ["fullName", null],
    ["ads_display_name", null],
    ["user_display_name", "PERSON_NAME"],
    ["user.fullName", "PERSON_NAME"],
    ["nombres", "PERSON_NAME"],
    ["nextToken", null],
    ["next_token", null],
    ["previous_page_token", null],
    // Where tokens rotate, the old credential.
    ["previous_token", "SECRET"],
    ["prevToken", "SECRET"],
    ["refresh_token", "SECRET"],
    ["owner_full_name", "PERSON_NAME"],
    ["tool_name", null],
    ["name", null],
    ["input_tokens", null],
    ["description", null],
  ];
  for (const [key, type] of types) assert.equal(fieldNameType(key), type, key);
});

test("a field name gives its whole value a type, when the value can be one", () => {
  const of = (key: string, text: string, over: Partial<Segment> = {}) =>
    fieldType(segmentOf(text, { key, ...over }));
  assert.equal(of("first_name", "Ana"), "PERSON_NAME");
  assert.equal(of("first_name", ""), null);
  assert.equal(of("first_name", "[NAME]"), null);
  assert.equal(of("email", "not given"), null);
  assert.equal(of("phone", "none"), null);
  assert.equal(of("phone", "34612345678", { numeric: true }), "PHONE");
  assert.equal(of("token", "1200", { numeric: true }), null);
  assert.equal(of("password", "hunter2"), "SECRET");
  // Under `address`: a street is an address, a host or a wallet is not.
  assert.equal(of("address", "12 Calle Mayor"), "ADDRESS");
  assert.equal(of("address", "api.example.com"), null);
  assert.equal(of("address", "db.internal:5432"), null);
  assert.equal(of("address", "0x52908400098527886E0F7030069857D2E4169EE7"), null);
  // A span attribute name: `server.address` is a host, `user.address` is not.
  assert.equal(of("server.address", "10 Downing St", { topLevel: true }), null);
  assert.equal(of("user.address", "10 Downing St", { topLevel: true }), "ADDRESS");
  assert.equal(of("http.request.header.authorization", "abc", { topLevel: true }), "SECRET");
});

test("display_name and full_name are a person's name only in a record about a person", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const masked = (value: unknown) => JSON.parse(redactText(JSON.stringify(value), all));
  const same = (value: unknown) => assert.deepEqual(masked(value), value);
  // Things: an ad network, a repository, two shared names together, a product with a name.
  same({ display_name: "TikTok Ads", id: 7 });
  same({ full_name: "acme/shop", stars: 12 });
  same({ name: "ads", display_name: "TikTok Ads", full_name: "TikTok Ads Manager" });
  same({ campaign: { displayName: "Summer Sale", email: "[EMAIL]" } });
  same([{ nombre: "Zapatos rojos", precio: 20 }]);
  // People: an email, a phone or a first name in the record, or a name that says who it is.
  assert.equal(
    masked({ display_name: "Ana Rios", email: "ana@example.com" }).display_name,
    "[NAME]",
  );
  assert.equal(masked({ fullName: "Ana Rios", phone: "+34 612 345 678" }).fullName, "[NAME]");
  assert.equal(masked({ full_name: "Ana Rios", first_name: "Ana" }).full_name, "[NAME]");
  assert.equal(masked({ user: { display_name: "Ana Rios" } }).user.display_name, "[NAME]");
  assert.equal(masked({ customers: [{ full_name: "Ana Rios" }] }).customers[0].full_name, "[NAME]");
  assert.equal(masked({ owner_full_name: "Ana Rios" }).owner_full_name, "[NAME]");
  // A span attribute under a person's namespace, as before.
  const attribute = { key: "user.full_name", topLevel: true };
  assert.equal(fieldType(segmentOf("Ana Rios", attribute)), "PERSON_NAME");
  // JSON inside a message, whole or cut: the object around the field decides there too.
  assert.equal(
    redactText(
      'Got {"display_name":"TikTok Ads","id":7} and {"display_name":"Ana","email":"a@b.co"}',
      all,
    ),
    'Got {"display_name":"TikTok Ads","id":7} and {"display_name":"[NAME]","email":"[EMAIL]"}',
  );
  assert.equal(
    redactText(
      'cut: "full_name":"Ana Rios","address":{"city":"Madrid"},"email":"a@b.co"} then',
      all,
    ),
    'cut: "full_name":"[NAME]","address":{"city":"[CITY]"},"email":"[EMAIL]"} then',
  );
  assert.equal(
    redactText('Got {"user":{"display_name":"Ana Rios"}} ok', all),
    'Got {"user":{"display_name":"[NAME]"}} ok',
  );
  const CUT = '{"rows":[{"full_name":"acme/shop","stars":2},{"full_name":"acme/site","sta';
  // A list cut inside its last record: that record is read as the one before it.
  assert.equal(
    redactText('{"rows":[{"full_name":"Ana","email":"a@b.co"},{"full_name":"Leo Vidal","ema', all),
    '{"rows":[{"full_name":"[NAME]","email":"[EMAIL]"},{"full_name":"[NAME]","ema',
  );
  assert.equal(redactText(CUT, all), CUT);
});

test("a government ID, a bank account or a card says the record is a person's", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const names = (field: string, value: Record<string, unknown>) =>
    JSON.parse(redactText(JSON.stringify({ [field]: "Ana Rios", ...value }), all))[field];
  const ids = [
    { ssn: "536-22-1234" },
    { passport: "X1234567" },
    { passport_number: "X1234567" },
    { driver_license: "D1234567" },
  ];
  for (const id of ids) {
    for (const field of ["full_name", "fullName", "display_name", "name"]) {
      assert.equal(names(field, id), "[NAME]", `${field} ${JSON.stringify(id)}`);
    }
  }
  const payer = [
    { iban: "GB82WEST12345698765432" },
    { card_number: "4111111111111111" },
    { account_number: "000123456789" },
  ];
  for (const number of payer) {
    assert.equal(names("full_name", number), "[NAME]", JSON.stringify(number));
    // A company and a savings account have these too.
    assert.equal(names("name", number), "Ana Rios", JSON.stringify(number));
    assert.equal(names("display_name", number), "Ana Rios", JSON.stringify(number));
  }
  // The same in JSON inside a message.
  assert.equal(
    redactText('Got {"full_name":"Ana Rios","ssn":"536-22-1234"} ok', all),
    'Got {"full_name":"[NAME]","ssn":"[US_SSN]"} ok',
  );
  // Software, a trip, a bank, and a holder that is a thing.
  assert.equal(names("name", { license_number: "AB-1234-XYZ" }), "Ana Rios");
  assert.equal(names("display_name", { license_number: "AB-1234-XYZ" }), "Ana Rios");
  assert.equal(names("name", { requires_passport: true }), "Ana Rios");
  assert.equal(names("full_name", { accepts_credit_card: true }), "Ana Rios");
  assert.equal(names("full_name", { swift: "DEUTDEFF500" }), "Ana Rios");
  const company = '{"company":{"full_name":"Acme Ltd","iban":"GB82WEST12345698765432"}}';
  assert.match(redactText(company, all), /"full_name":"Acme Ltd"/);
  // They say nothing about a city.
  assert.match(redactText('{"city":"Madrid","ssn":"536-22-1234"}', all), /"city":"Madrid"/);
});

test("mobile is a phone number, not a count of mobile traffic", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const same = (text: string) => assert.equal(redactText(text, all), text);
  same('{"mobile":125000}');
  same('{"mobile":"125000"}');
  same('{"clicks_mobile":1250000.5}');
  same('{"mobile":"12,500,000"}');
  same('{"desktop":98000000,"mobile":125000000}');
  same('Result {"desktop":980000,"mobile":125000} ok');
  for (const phone of ['"+34 612 345 678"', '"612345678"', "5511912345678", '"555-0134"']) {
    assert.equal(redactText(`{"mobile":${phone}}`, all), '{"mobile":"[PHONE]"}', phone);
  }
  assert.equal(redactText('{"phone":125000}', all), '{"phone":"[PHONE]"}');
});

test("a delivery driver is not a driving licence", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const same = (text: string) => assert.equal(redactText(text, all), text);
  same("missed the driver for ORD-1010");
  same("The driver left. Order ORD-1010 is late");
  same("driver id DRV-1042");
  same('{"driver":"DRV-1042","driver_id":"DRV-1042","order_id":"ORD-1010"}');
  for (const text of [
    "driver's license D1234567",
    "driver’s licence: D1234567",
    "Drivers license D1234567",
    "driver license number D1234567",
    "driving licence D1234567",
  ]) {
    assert.match(redactText(text, all), /\[DRIVER_LICENSE\]$/, text);
  }
  assert.equal(
    redactText('{"driver_license":"D1234567"}', all),
    '{"driver_license":"[DRIVER_LICENSE]"}',
  );
});

test("ship_to is an address when its value looks like one, and an order is not a person", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const same = (text: string) => assert.equal(redactText(text, all), text);
  for (const key of ["ship_to", "shipTo", "deliver_to", "delivery_to", "bill_to"]) {
    assert.equal(
      redactText(`{"${key}":"5 Quay Street, Leeds LS2 7EQ"}`, all),
      `{"${key}":"[ADDRESS]"}`,
    );
  }
  same('{"ship_to":"CUST-1042"}');
  same('{"ship_to":"Leeds warehouse"}');
  same('{"shipping_address":"CUST-1042"}');
  assert.equal(redactText('{"address":"Hauptstraße 5"}', all), '{"address":"[ADDRESS]"}');
  assert.equal(redactText('{"address":"東京都千代田区1丁目"}', all), '{"address":"[ADDRESS]"}');
  // The name of what was ordered, next to where it goes.
  assert.equal(
    redactText('{"name":"Blue Lamp","shipping_address":"5 Quay Street"}', all),
    '{"name":"Blue Lamp","shipping_address":"[ADDRESS]"}',
  );
  // The name of who lives there: the object is an address, or a person.
  assert.equal(
    redactText('{"ship_to":{"name":"Ana Sousa","address":"5 Quay Street"}}', all),
    '{"ship_to":{"name":"[NAME]","address":"[ADDRESS]"}}',
  );
  assert.equal(
    redactText('{"customer":{"name":"Ana Sousa","address":"5 Quay Street"}}', all),
    '{"customer":{"name":"[NAME]","address":"[ADDRESS]"}}',
  );
});

test("a name next to an address is a person's under billing, shipping and delivery", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const nameIn = (holder: string, value: Record<string, unknown>) =>
    JSON.parse(redactText(JSON.stringify({ [holder]: value }), all))[holder];
  const address = "12 Elm Road, York";
  for (const holder of ["billing", "shipping", "delivery", "billing_details", "shippingInfo"]) {
    assert.equal(nameIn(holder, { name: "Ana Lopez", address }).name, "[NAME]", holder);
  }
  assert.equal(nameIn("shipping", { full_name: "Ana Lopez", address }).full_name, "[NAME]");
  const parts = { name: "Ana Lopez", address: { line1: address, city: "York" } };
  assert.equal(nameIn("shipping", parts).name, "[NAME]");
  assert.equal(nameIn("shipping", { name: "Ana Lopez", postal_code: "28013" }).name, "[NAME]");
  // No address: the name of a service. Another holder: a product, a shop, an ad account.
  assert.equal(nameIn("shipping", { name: "Express Saver", price: 5 }).name, "Express Saver");
  assert.equal(nameIn("order", { name: "Blue Lamp", address }).name, "Blue Lamp");
  assert.equal(nameIn("account", { display_name: "Acme Ads", id: 7 }).display_name, "Acme Ads");
});

test("a house number with its letter is an address, the id of a customer is not", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  assert.equal(redactText('{"address":"221B"}', all), '{"address":"[ADDRESS]"}');
  assert.equal(redactText('{"address_line2":"4B"}', all), '{"address_line2":"[ADDRESS]"}');
  for (const id of ['{"address":"CUST-1042"}', '{"address":"10425"}']) {
    assert.equal(redactText(id, all), id);
  }
});

test("a paging token stays readable, a credential does not", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const page =
    '{"nextToken":"CAUQAA8xZ2h1","next_token":"b26v89c19zqg8o3f","previousPageToken":"abc123"}';
  assert.equal(redactText(page, all), page);
  assert.match(redactText('{"token":"b26v89c19zqg8o3f"}', all), /"\[[A-Z_]+\]"/);
  assert.match(redactText('{"accessToken":"b26v89c19zqg8o3f"}', all), /"\[[A-Z_]+\]"/);
});

test("a card in a row of digits needs something that says card, a printed one does not", () => {
  const cards = (text: string, key: string | null = null, strict = false) =>
    findWithRule(ruleOf("CREDIT_CARD"), { text, key }, { strict }).length;
  // The ids of images, files and ads pass the card check by chance.
  assert.equal(cards("4111111111111111"), 0);
  assert.equal(cards("images:\n4111111111111111 a.png\n2223003122003222 b.png"), 0);
  assert.equal(cards("pixel_id: 4111111111111111"), 0);
  assert.equal(cards('{"postId":"4111111111111111"'), 0);
  assert.equal(cards("https://ads.example.com/act/4111111111111111/insights"), 0);
  assert.equal(cards("order #4111111111111111"), 0);
  // Printed in groups, or in Strict.
  assert.equal(cards("4111 1111 1111 1111"), 1);
  assert.equal(cards("pixel_id: 4111 1111 1111 1111"), 1);
  assert.equal(cards("pixel_id: 4111111111111111", null, true), 1);
  // A word before it.
  for (const word of ["my card is ", "/pay?card=", "cardNumber=", "creditCard: ", "cards: "]) {
    assert.equal(cards(`${word}4111111111111111`), 1, word);
  }
  assert.equal(cards("Kartennummer 4111111111111111"), 1);
  assert.equal(cards("mi tarjeta 4111111111111111"), 1);
  // An expiry date or a security code after it, but not any date.
  assert.equal(cards("4111111111111111, exp 08/27, CVV 123"), 1);
  assert.equal(cards("4111111111111111, 08/27"), 1);
  assert.equal(cards("4111111111111111 cvc 123"), 1);
  assert.equal(cards("4111111111111111 expires 2026-08-27"), 0);
  assert.equal(cards("4111111111111111, 08/27/2026"), 0);
  // The field itself.
  assert.equal(cards("4111111111111111", "pixel_id"), 0);
  assert.equal(cards("4111111111111111", "card_id"), 0);
  assert.equal(cards("4111111111111111", "card_number"), 1);
  assert.equal(cards("4111111111111111", "pan"), 1);
});

test("a card is found with the digits of a date or a code after a space", () => {
  const cards = (text: string) =>
    findWithRule(ruleOf("CREDIT_CARD"), { text, key: null }, LOOSE).map((finding) =>
      text.slice(finding.start, finding.end),
    );
  const run = "4111111111111111";
  assert.deepEqual(cards(`${run} 08/27`), [run]);
  assert.deepEqual(cards(`my card ${run} 08 27 123`), [run]);
  assert.deepEqual(cards("4111 1111 1111 1111 08/27 123"), ["4111 1111 1111 1111"]);
  assert.deepEqual(cards("5555-5555-5555-4444 08/27"), ["5555-5555-5555-4444"]);
  assert.deepEqual(cards("3782 822463 10005 08/27"), ["3782 822463 10005"]);
  // Nothing says card, or the number is none.
  assert.deepEqual(cards(`${run} 42 files`), []);
  assert.deepEqual(cards(`${run} 08/27/2026`), []);
  assert.deepEqual(cards("4111 1111 1111 1112 08/27"), []);
  assert.deepEqual(cards("12 4111 11 1111 1111 11 08"), []);
});

test("a card in a row of digits: a word after it can say card", () => {
  const cards = (text: string) =>
    findWithRule(ruleOf("CREDIT_CARD"), { text, key: null }, LOOSE).length;
  const run = "4111111111111111";
  for (const after of ["is my card number", "is my new credit card", "es mi tarjeta"]) {
    assert.equal(cards(`${run} ${after}`), 1, after);
  }
  assert.equal(cards(`${run} ist meine Kreditkartennummer`), 1);
  for (const after of [
    "business_card.png",
    "is business_card.png",
    "is the card id",
    "is the card_image",
    "is my order",
    "cards were sold",
    "is the post about a card game",
  ]) {
    assert.equal(cards(`${run} ${after}`), 0, after);
  }
});

test("a card in a row of digits: the payment around it can say card", () => {
  const number = "4111111111111111";
  const masked = (value: unknown, key: string | null = null) => {
    const collector = createCollector();
    collector.value(value, () => {}, { key, topLevel: key !== null });
    return collector.segments.some((segment) =>
      detectSegment(segment, all(false)).some(({ type }) => type === "CREDIT_CARD"),
    );
  };
  for (const value of [
    { payment: { number, holder: "Ana Rios" } },
    { payment: { number: Number(number) } },
    { billing: { number, zip: "28001" } },
    { checkout: { payment: { method: "credit_card", number } } },
    { payment: { details: { number } } },
    { paymentMethod: { number } },
    { cardholder_name: "Ana Rios", number },
    { cardHolder: "Ana Rios", number },
    `Tool said {"checkout":{"payment":{"method":"wire","number":"${number}"`,
  ]) {
    assert.equal(masked(value), true, JSON.stringify(value));
  }
  assert.equal(masked(number, "payment.number"), true);
  for (const value of [
    { payment: { id: number } },
    { payment: { reference: number, holder: "Ana Rios" } },
    { billing: { invoice: { number } } },
    { order: { number } },
    { number, payment_method: "visa" },
    { images: [number, "2223003122003222"] },
    `Tool said {"order":{"number":"${number}"`,
    `Tool said {"payment":{"id":"${number}"`,
  ]) {
    assert.equal(masked(value), false, JSON.stringify(value));
  }
  assert.equal(masked(number, "order.number"), false);
});

test("a card in a row of digits: the object around it can say card", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const masked = (value: unknown) => JSON.parse(redactText(JSON.stringify(value), all));
  const number = "4111111111111111";
  assert.equal(masked({ card: { number } }).card.number, "[CARD]");
  assert.equal(masked({ card: { number: Number(number) } }).card.number, "[CARD]");
  assert.equal(masked({ number, cvc: "123" }).number, "[CARD]");
  assert.equal(masked({ number, exp_month: 8, exp_year: 2027 }).number, "[CARD]");
  assert.equal(masked({ image: { number, title: "a.png" } }).image.number, number);
});

test("a city is masked only in a record about a person or an address", () => {
  const all = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s");
  const masked = (value: unknown) => JSON.parse(redactText(JSON.stringify(value), all));
  const same = (value: unknown) => assert.deepEqual(masked(value), value);
  same({ city: "Madrid" });
  same({ projects: [{ title: "Office", city: "Madrid" }] });
  same({ owner_email: "[EMAIL]", projects: [{ title: "Office", city: "Madrid" }] });
  same({ location: { city: "Madrid", country: "ES" } });
  // A count or a code is no city.
  same({ rejected: { wrong_city: 9, wrong_email: 2 } });
  same({ email: "[EMAIL]", city: "12" });
  for (const field of [
    { email: "ana@example.com" },
    { phone: "+34 612 345 678" },
    { first_name: "Ana" },
    { address: "Calle Mayor 12" },
    { postal_code: "28013" },
    { ip: "203.0.113.42" },
  ]) {
    assert.equal(masked({ ...field, city: "Madrid" }).city, "[CITY]", Object.keys(field)[0]);
  }
  // The holder, or the name itself, says whose city it is.
  assert.equal(masked({ customer: { city: "Madrid" } }).customer.city, "[CITY]");
  assert.equal(masked({ billing_address: { city: "Madrid" } }).billing_address.city, "[CITY]");
  assert.equal(masked({ customer_city: "Madrid" }).customer_city, "[CITY]");
  assert.equal(masked({ shippingCity: "Madrid" }).shippingCity, "[CITY]");
  // A location inside a record about a person.
  const lead = { email: "ana@example.com", location: { city: "Madrid" } };
  assert.equal(masked(lead).location.city, "[CITY]");
  assert.equal(masked({ user: { location: { city: "Madrid" } } }).user.location.city, "[CITY]");
  // The same in JSON inside a message.
  assert.equal(
    redactText(
      'Got {"title":"Office","city":"Madrid"} and {"email":"a@b.co","city":"Madrid"}',
      all,
    ),
    'Got {"title":"Office","city":"Madrid"} and {"email":"[EMAIL]","city":"[CITY]"}',
  );
  assert.equal(
    redactText('Got {"user":{"location":{"city":"Madrid"}}} ok', all),
    'Got {"user":{"location":{"city":"[CITY]"}}} ok',
  );
  // A span attribute under a person's namespace, as before.
  assert.equal(fieldType(segmentOf("Madrid", { key: "user.city", topLevel: true })), "CITY");
});

test("under a field that holds a record's id, a check digit alone finds nothing", () => {
  const found = (id: string, text: string, key: string | null, strict = false) =>
    findWithRule(ruleOf(id), { text, key }, { strict }).length;
  assert.equal(found("IBAN", "BE71 0961 2345 6769", null), 1);
  assert.equal(found("IBAN", "BE71 0961 2345 6769", "span_id"), 0);
  assert.equal(found("IBAN", "BE71 0961 2345 6769", "iban"), 1);
  assert.equal(found("IBAN", "BE71 0961 2345 6769", "span_id", true), 1);
  // A UUID: hyphens between the groups are not an IBAN's.
  assert.equal(found("IBAN", "0b1c2d3e-4f50-4a6b-be71-096123456769", null), 0);
  assert.equal(found("TR_TCKN", "10000000146", "national_id"), 1);
  assert.equal(found("TR_TCKN", "10000000146", "invocationId"), 0);
  assert.equal(found("EMAIL", "ana@example.com", "user_id"), 1);
});

test("a field name is context for its value, in snake_case and in camelCase", () => {
  const found = (key: string | null) =>
    findWithRule(ruleOf("TR_TCKN"), { text: "10000000146", key }, { strict: false }).length;
  assert.equal(found(null), 0);
  assert.equal(found("tc_kimlik_no"), 1);
  assert.equal(found("tcKimlikNo"), 1);
  assert.equal(found("order_id"), 0);
});

test("`name` is a person only next to a field about a person, and not under a place or a company", () => {
  const scope = (keys: string[], name: string | null): Scope => ({
    name,
    keys,
    tool: false,
    parent: null,
  });
  const of = (keys: string[], name: string | null = null) =>
    fieldType(segmentOf("Ana Rios", { key: "name", scope: scope(keys, name) }));
  assert.equal(of(["name", "email"]), "PERSON_NAME");
  assert.equal(of(["name", "phone"], "customer"), "PERSON_NAME");
  assert.equal(of(["name", "description"]), null);
  assert.equal(of(["name", "phone"], "store"), null);
  assert.equal(of(["name", "email"], "merchants"), null);
  assert.equal(of(["name", "email"], "pickupLocation"), null);
  assert.equal(fieldType(segmentOf("Ana Rios", { key: "name" })), null);
});

test("every type can be found, and its example changes", () => {
  const byRule = new Set<PiiType>(PII_RULES.map((rule) => rule.type));
  for (const type of PII_TYPES) {
    if (type.found === "pattern") assert.ok(byRule.has(type.id), `${type.id} has no rule`);
    const types = detectSegment(segmentOf(type.example), {
      ...all(false),
      types: new Set([type.id]),
    }).map((finding) => finding.type);
    assert.ok(types.includes(type.id), `${type.id}: ${type.example}`);
  }
});

test("the template holds every type", () => {
  const types = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, "s").types;
  assert.equal(types.size, PII_TYPE_IDS.length);
});

test("in Strict, a number after a dialing prefix is a phone, not an ID on its check digit", () => {
  const found = (text: string) =>
    findWithRule(ruleOf("CA_SIN"), { text, key: null }, { strict: true }).map((finding) =>
      text.slice(finding.start, finding.end),
    );
  assert.deepEqual(found("my phone is +34 612 345 678"), []);
  assert.deepEqual(found("my phone is +1-612 345 678"), []);
  assert.deepEqual(found("ref 612 345 678"), ["612 345 678"]);
});

test("a name after a phrase that introduces one, in six languages; only the name is masked", () => {
  const names = (text: string) =>
    findWithRule(ruleOf("NAME_INTRO"), { text, key: null }, { strict: false }).map((finding) =>
      text.slice(finding.start, finding.end),
    );
  const found: [string, string[]][] = [
    ["Hi, my name is Ana Rios and I need help.", ["Ana Rios"]],
    ["My name's Jonas.", ["Jonas"]],
    ["You can call me Lucía.", ["Lucía"]],
    ["Hola, me llamo José Núñez.", ["José Núñez"]],
    ["mi nombre es Juan de la Cruz, gracias", ["Juan de la Cruz"]],
    ["Buongiorno, mi chiamo Giulia Bianchi.", ["Giulia Bianchi"]],
    ["il mio nome è Marco", ["Marco"]],
    ["Olá, meu nome é João Silva", ["João Silva"]],
    ["Me chamo Beatriz.", ["Beatriz"]],
    ["Guten Tag, ich heiße Jonas Weber.", ["Jonas Weber"]],
    ["Mein Name ist Anna-Lena Schmidt", ["Anna-Lena Schmidt"]],
    ["Bonjour, je m’appelle Jean-Luc Dupont.", ["Jean-Luc Dupont"]],
    ["mon nom est Claire O'Brien", ["Claire O'Brien"]],
    ["MY NAME IS: Ana", ["Ana"]],
  ];
  for (const [text, expected] of found) assert.deepEqual(names(text), expected, text);
  for (const text of [
    "please call me back tomorrow",
    "Call me Monday about the order",
    "my name is not important",
    "I am Ana Rios",
    "soy Ana Rios",
    "je suis Claire",
    "the call means nothing",
    "rename_my_name_is_x",
  ]) {
    assert.deepEqual(names(text), [], text);
  }
});

/**
 * Each check digit against values published by the issuer or the standard (test cards, IBAN
 * registry examples, the samples of national id documentation), and each with its check
 * character changed. The corpus builds its ids with these same functions, so only fixed values
 * can show that a check is the real one.
 */
const PUBLISHED: [check: (text: string) => boolean, valid: string[], invalid: string[]][] = [
  [
    card,
    [
      "4111111111111111",
      "5555555555554444",
      "378282246310005",
      "6011111111111117",
      "3530111333300000",
    ],
    ["4111111111111112", "5555555555554445", "378282246310006"],
  ],
  [
    iban,
    [
      "GB82WEST12345698765432",
      "DE89370400440532013000",
      "FR1420041010050500013M02606",
      "NL91ABNA0417164300",
    ],
    ["GB82WEST12345698765431", "GB83WEST12345698765432", "DE89370400440532013001"],
  ],
  [base58check, ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"], ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"]],
  [
    nanoChecksum,
    [
      "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3",
      "xrb_1111111111111111111111111111111111111111111111111111hifc8npp",
    ],
    [
      "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr1",
      "nano_1111111111111111111111111111111111111111111111111111hifc8npq",
    ],
  ],
  [tckn, ["10000000146"], ["10000000147"]],
  [pesel, ["44051401359", "02070803628"], ["44051401358"]],
  [codiceFiscale, ["RSSMRA85T10A562S"], ["RSSMRA85T10A562T"]],
  [dni, ["12345678Z"], ["12345678A"]],
  [nie, ["X1234567L"], ["X1234567M"]],
  [nir, ["255081416802538"], ["255081416802539"]],
  [verhoeff, ["2363", "234123412346"], ["2364", "234123412347"]],
  [cpf, ["52998224725"], ["52998224726"]],
  [cnpj, ["11222333000181", "12ABC34501DE35"], ["11222333000182", "12ABD34501DE35"]],
  [nhs, ["9434765919"], ["9434765918"]],
  [steuerId, ["86095742719", "65929970489"], ["86095742718"]],
  [bsn, ["111222333"], ["111222334"]],
  [personnummer, ["8112189876"], ["8112189877"]],
  [hetu, ["131052-308T"], ["131052-308U"]],
  [ean13, ["4006381333931"], ["4006381333932"]],
  [nifPt, ["123456789"], ["123456788"]],
  [belgianNn, ["85073003328"], ["85073003329"]],
  [rut, ["12.345.678-5"], ["12.345.678-6"]],
  [chinaId, ["11010519491231002X"], ["110105194912310021"]],
  [nric, ["S1234567D"], ["S1234567E"]],
  [rrn, ["8801011234568"], ["8801011234569"]],
  [tfn, ["123456782"], ["123456783"]],
  [aba, ["011000015", "021000021"], ["011000016"]],
  [vin, ["1M8GDM9AXKP042788"], ["1M8GDM9AYKP042788"]],
];

test("each check digit accepts published values and refuses them with the check changed", () => {
  for (const [check, valid, invalid] of PUBLISHED) {
    for (const value of valid) assert.equal(check(value), true, `${check.name} ${value}`);
    for (const value of invalid) assert.equal(check(value), false, `${check.name} ${value}`);
  }
  // A Maestro test card is a card, and only Maestro issues it.
  assert.equal(card("6759649826438453"), true);
  assert.equal(maestroOnly("6759649826438453"), true);
  assert.equal(maestroOnly("4111111111111111"), false);
});

test("blake2b gives the RFC 7693 digest of abc", () => {
  const digest = blake2b(new TextEncoder().encode("abc"), 64);
  assert.equal(
    Buffer.from(digest).toString("hex"),
    "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
  );
});
