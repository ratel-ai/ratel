import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  buildQuickstart,
  buildQuickstartSet,
  otlpBaseEndpoint,
  QUICKSTART_CAPTURE_ENV,
  QUICKSTART_KEY_ENV,
  QUICKSTART_LANG_LABELS,
  QUICKSTART_LANGS,
  type QuickstartTarget,
} from "@/lib/console/onboarding/quickstart";
import { onboardingKeyNote } from "./key-note";

const TARGET: QuickstartTarget = {
  endpoint: "https://app.ratel.sh/api/v1/traces",
  serviceName: "support-copilot",
};

test("every language is labelled and buildable", () => {
  for (const lang of QUICKSTART_LANGS) {
    const snippet = buildQuickstart(lang, TARGET);
    assert.equal(snippet.lang, lang);
    assert.ok(QUICKSTART_LANG_LABELS[lang], `${lang} has a tab label`);
    assert.ok(snippet.code.length > 0, `${lang} has a body`);
  }
});

test("no snippet inlines a key — each reads it from the environment", () => {
  for (const lang of QUICKSTART_LANGS) {
    const { code, install } = buildQuickstart(lang, TARGET);
    assert.ok(code.includes(QUICKSTART_KEY_ENV), `${lang} names ${QUICKSTART_KEY_ENV}`);
    assert.ok(!/rtl_/.test(code), `${lang} carries no key-shaped literal`);
    // `$VAR` (shell) and `{os.environ[...]}` (Python f-string) read the key.
    assert.ok(!/Bearer(?:\s+|%20)(?![${])/.test(code), `${lang} passes no literal bearer token`);
    if (install) assert.ok(!install.includes("rtl_"), `${lang} install line is key-free`);
  }
});

test("every snippet targets the endpoint it was built for", () => {
  const self = { endpoint: "http://localhost:3000/api/v1/traces", serviceName: "local" };
  for (const lang of QUICKSTART_LANGS) {
    assert.ok(
      buildQuickstart(lang, self).code.includes(self.endpoint),
      `${lang} points at the passed endpoint, not a hardcoded host`,
    );
  }
});

test("TypeScript wires the SDK's span processor onto a host provider", () => {
  const { code, install } = buildQuickstart("typescript", TARGET);
  assert.match(code, /import \{ RatelSpanProcessor \} from "@ratel-ai\/sdk\/otel";/);
  assert.match(
    code,
    /new RatelSpanProcessor\(\{\n {6}endpoint: "https:\/\/app\.ratel\.sh\/api\/v1\/traces",\n {4}\}\),/,
  );
  assert.match(code, /serviceName: "support-copilot",/);
  // Every line stays inside the snippet box's width, so nothing soft-wraps into
  // a hanging, unindented continuation.
  for (const line of code.split("\n")) {
    assert.ok(line.length <= 72, `line stays readable without wrapping: ${line}`);
  }
  assert.match(code, /sdk\.start\(\);/);
  // The OTel packages are optional peers of the SDK: a snippet that
  // omits them from the install line fails at import, not at export time.
  assert.ok(install);
  for (const pkg of [
    "@ratel-ai/sdk",
    "@opentelemetry/api",
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/exporter-trace-otlp-proto",
  ]) {
    assert.ok(install.includes(pkg), `install line covers ${pkg}`);
  }
});

test("the no-SDK env-var tab comes first, the SDK second", () => {
  // An app that already runs OTel needs no Ratel package; TypeScript is the
  // cloud SDK; Python is the plain OTel SDK (there is no Python cloud SDK);
  // curl is the zero-install check.
  assert.deepEqual([...QUICKSTART_LANGS], ["otel", "typescript", "python", "curl"]);
});

test("the OTel base address drops the exporter's own /v1/traces suffix", () => {
  assert.equal(otlpBaseEndpoint("https://app.ratel.sh/api/v1/traces"), "https://app.ratel.sh/api");
  assert.equal(otlpBaseEndpoint("http://localhost:3000/v1/traces"), "http://localhost:3000");
  assert.equal(otlpBaseEndpoint("http://localhost:3000/v1/traces/"), "http://localhost:3000");
  assert.equal(otlpBaseEndpoint("http://localhost:3000"), "http://localhost:3000");
});

test("Existing OTel exporter sets the two OTLP env vars for this install", () => {
  const { code, install } = buildQuickstart("otel", {
    endpoint: "http://localhost:3000/v1/traces",
    serviceName: "local",
  });
  assert.equal(install, null);
  assert.match(code, /^export OTEL_EXPORTER_OTLP_ENDPOINT="http:\/\/localhost:3000"$/m);
  assert.match(
    code,
    /^export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20\$RATEL_API_KEY"$/m,
  );
  assert.ok(!code.includes(QUICKSTART_CAPTURE_ENV), "capture stays off by default");
  assert.ok(
    buildQuickstart("otel", { ...TARGET, captureContent: true }).code.includes(
      `export ${QUICKSTART_CAPTURE_ENV}=SPAN_AND_EVENT`,
    ),
  );
});

test("Python exports to this install with the OTel SDK", () => {
  const { code, install } = buildQuickstart("python", TARGET);
  assert.equal(install, "pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http");
  assert.match(code, /^ {4}endpoint="https:\/\/app\.ratel\.sh\/api\/v1\/traces",$/m);
  assert.match(code, /f"Bearer \{os\.environ\['RATEL_API_KEY'\]\}"/);
  assert.match(code, /"service\.name": "support-copilot"/);
  assert.ok(!code.includes("cloud-sdk"), "Python names no cloud SDK package");
  assert.ok(
    buildQuickstart("python", { ...TARGET, captureContent: true }).code.includes(
      `os.environ["${QUICKSTART_CAPTURE_ENV}"] = "SPAN_AND_EVENT"`,
    ),
  );
});

test("curl needs no install and posts a decodable OTLP body", () => {
  const { code, install } = buildQuickstart("curl", TARGET);
  assert.equal(install, null);
  assert.match(code, /^curl -X POST https:\/\/app\.ratel\.sh\/api\/v1\/traces/);
  assert.match(code, /Authorization: Bearer \$RATEL_API_KEY/);

  // The -d payload, as the shell hands it to curl, has to survive JSON.parse
  // and carry the gen_ai attributes the pipeline aggregates on — a snippet
  // that 400s is worse than no snippet.
  const span = curlSpan(code);
  const keys = span.attributes.map((a) => a.key);
  assert.deepEqual(keys, [
    "gen_ai.provider.name",
    "gen_ai.request.model",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.output_tokens",
  ]);
});

test("curl stamps its span with the time it runs, so Traces' recent range shows it", () => {
  const before = Date.now();
  const span = curlSpan(buildQuickstart("curl", TARGET).code);
  const after = Date.now();
  const startMs = Number(span.startTimeUnixNano.slice(0, -6));
  const endMs = Number(span.endTimeUnixNano.slice(0, -6));
  // `date +%s` has whole seconds: allow the second the shell started in.
  assert.ok(startMs >= before - 1000 && startMs <= after, `start ${startMs} is now`);
  assert.ok(endMs >= startMs, "the span ends after it starts");
  assert.ok(endMs - startMs < 5000, "the span stays short");
});

interface CurlSpan {
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string }[];
}

/** Run the snippet in `sh` with `curl` stubbed to print its `-d` body, and return the span. */
function curlSpan(code: string): CurlSpan {
  const stub =
    'curl() { while [ "$#" -gt 0 ]; do [ "$1" = "-d" ] && printf "%s" "$2"; shift; done; }';
  const body = execFileSync("sh", ["-c", `${stub}\n${code}`], {
    encoding: "utf8",
    env: { ...process.env, [QUICKSTART_KEY_ENV]: "test" },
  });
  const parsed = JSON.parse(body) as {
    resourceSpans: { scopeSpans: { spans: CurlSpan[] }[] }[];
  };
  return parsed.resourceSpans[0].scopeSpans[0].spans[0];
}

test("a service name that carries a quote cannot break out of the literal", () => {
  const hostile = { ...TARGET, serviceName: 'evil" + leak + "' };
  assert.match(
    buildQuickstart("typescript", hostile).code,
    /serviceName: "evil\\" \+ leak \+ \\"",/,
  );
});

test("buildQuickstartSet returns one entry per language", () => {
  const set = buildQuickstartSet(TARGET);
  assert.deepEqual(Object.keys(set).sort(), [...QUICKSTART_LANGS].sort());
  for (const lang of QUICKSTART_LANGS) {
    assert.deepEqual(set[lang], buildQuickstart(lang, TARGET));
  }
});

// The snippet every existing surface hands out, pinned so the capture option
// can never change it by accident.
const TYPESCRIPT_WITHOUT_CAPTURE = [
  'import { NodeSDK } from "@opentelemetry/sdk-node";',
  'import { RatelSpanProcessor } from "@ratel-ai/sdk/otel";',
  "",
  "const sdk = new NodeSDK({",
  '  serviceName: "support-copilot",',
  "  spanProcessors: [",
  "    // Reads RATEL_API_KEY. Forwards gen_ai.* / ratel.* spans to",
  "    // Ratel; any exporter you already run is left untouched.",
  "    new RatelSpanProcessor({",
  '      endpoint: "https://app.ratel.sh/api/v1/traces",',
  "    }),",
  "  ],",
  "});",
  "",
  "sdk.start();",
].join("\n");

test("content capture is off by default and leaves every snippet unchanged", () => {
  assert.equal(buildQuickstart("typescript", TARGET).code, TYPESCRIPT_WITHOUT_CAPTURE);
  for (const lang of QUICKSTART_LANGS) {
    const implicit = buildQuickstart(lang, TARGET);
    const explicit = buildQuickstart(lang, { ...TARGET, captureContent: false });
    assert.deepEqual(explicit, implicit, `${lang} is identical when capture is off`);
    assert.ok(!implicit.code.includes(QUICKSTART_CAPTURE_ENV), `${lang} omits the capture switch`);
  }
});

test("content capture is emitted only when asked, before the SDK starts", () => {
  const { code, install } = buildQuickstart("typescript", { ...TARGET, captureContent: true });
  assert.match(
    code,
    /process\.env\.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT =\n {2}"SPAN_AND_EVENT";/,
  );
  assert.equal(code.split(QUICKSTART_CAPTURE_ENV).length, 2, "the switch appears once");
  assert.ok(
    code.indexOf(QUICKSTART_CAPTURE_ENV) < code.indexOf("const sdk"),
    "the gate is set before the provider is built",
  );
  // Everything else is the snippet a customer already knows.
  const withoutCapture = code
    .split("\n")
    .filter(
      (line) => !/content capture|along on the spans|process\.env|"SPAN_AND_EVENT"/i.test(line),
    )
    .join("\n")
    .replace("\n\n\n", "\n\n");
  assert.equal(withoutCapture, TYPESCRIPT_WITHOUT_CAPTURE);
  for (const line of code.split("\n")) {
    assert.ok(line.length <= 72, `line stays readable without wrapping: ${line}`);
  }
  assert.equal(
    install,
    buildQuickstart("typescript", TARGET).install,
    "no extra package to install",
  );
});

test("curl has no instrumentation to switch, so capture leaves it alone", () => {
  assert.deepEqual(
    buildQuickstart("curl", { ...TARGET, captureContent: true }),
    buildQuickstart("curl", TARGET),
  );
});

test("buildQuickstartSet passes the capture choice through", () => {
  const set = buildQuickstartSet({ ...TARGET, captureContent: true });
  assert.ok(set.typescript.code.includes(QUICKSTART_CAPTURE_ENV));
});

test("a key the edition kept can be revealed later, in upstream's words", () => {
  assert.equal(
    onboardingKeyNote(true),
    "Treat this API key like a password. Copy it now or reveal it later in Project settings.",
  );
});

test("without an edition that keeps keys, the key is not shown again", () => {
  assert.equal(
    onboardingKeyNote(false),
    "Treat this API key like a password. Copy it now; it is not shown again.",
  );
});
