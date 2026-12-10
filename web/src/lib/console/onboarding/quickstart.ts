/**
 * The "send your first trace" snippets, in one place so the dashboard empty
 * state, the onboarding key reveal, and Settings all hand out the same wiring.
 * Pure string builders — no React, no env reads — so the snippets we ship are
 * unit-testable (see quickstart.test.ts).
 *
 * "Existing OTel exporter" is the first tab: an app that already runs an
 * OpenTelemetry SDK (any language) needs only the two standard OTLP env vars,
 * no Ratel package. The exporter appends `/v1/traces` to the base address.
 *
 * TypeScript is the SDK path: `@ratel-ai/sdk/otel` exposes
 * `RatelSpanProcessor`, a filtered batch processor you compose onto a provider
 * *you* own, so an existing exporter (Langfuse, a vendor OTLP endpoint) keeps
 * working. The SDK has no default address, so the snippet always names this
 * install's traces URL (`endpoint`).
 *
 * Python has no OTLP span processor in the SDK, so its tab is the plain OTel SDK with an OTLP/HTTP
 * exporter pointed at this install; any GenAI instrumentation (OpenInference,
 * opentelemetry-instrumentation-*) then sends its spans through it.
 *
 * curl is the second tab: it needs nothing installed, which is what you want
 * when the question is "is my key even working?", and it's the honest answer
 * for every runtime the SDK doesn't cover yet.
 *
 * No snippet inlines the key. Every one reads {@link QUICKSTART_KEY_ENV} from
 * the environment, so a copied snippet is never a leaked secret.
 */

export const QUICKSTART_LANGS = ["otel", "typescript", "python", "curl"] as const;

export type QuickstartLang = (typeof QUICKSTART_LANGS)[number];

/** Tab labels — spelled the way each ecosystem spells itself. */
export const QUICKSTART_LANG_LABELS: Record<QuickstartLang, string> = {
  otel: "Existing OTel exporter",
  typescript: "TypeScript",
  python: "Python",
  curl: "curl",
};

/** The env var every snippet reads the project API key from. */
export const QUICKSTART_KEY_ENV = "RATEL_API_KEY";

export interface QuickstartTarget {
  /**
   * Absolute OTLP traces URL, e.g. `https://ratel.example.com/v1/traces` (the standard OTLP path; `/api/v1/traces` is the same route).
   * Passed explicitly rather than left to the SDK default so the snippet is
   * correct on self-hosted and preview deployments too.
   */
  endpoint: string;
  /**
   * Project slug, emitted as the OTel `service.name`. This is the name traces
   * group under on the dashboard, so it has to match the project they land in.
   */
  serviceName: string;
  /**
   * Opt the snippet into content capture: search queries and tool arguments
   * ride along on the spans. Off by default, and when off the snippet is
   * byte-identical to the one we have always handed out.
   */
  captureContent?: boolean;
}

/**
 * The OTel GenAI content-capture switch. `RatelSpanProcessor` has no capture
 * option of its own (it forwards whatever the spans carry), so the snippet
 * flips the ecosystem gate the Ratel SDK and other GenAI instrumentations read.
 */
export const QUICKSTART_CAPTURE_ENV = "OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT";

/** Full capture: content on the span and as span events. */
export const QUICKSTART_CAPTURE_MODE = "SPAN_AND_EVENT";

/** A language's snippet plus the one-line install that precedes it. */
export interface QuickstartSnippet {
  lang: QuickstartLang;
  /** Shell command that installs what the snippet imports; null when nothing is needed. */
  install: string | null;
  /** The runnable snippet body. */
  code: string;
}

/**
 * Quote a value for embedding in a source-string literal. Double-quoted with
 * JSON escaping, which is valid in every target (TypeScript, Python, shell) — a project slug is
 * kebab-case today, but a name that later carries a quote must not be able to
 * break out of the literal and produce a broken (or misleading) snippet.
 */
function quoted(value: string): string {
  return JSON.stringify(value);
}

/**
 * The lines that switch content capture on, set before the SDK starts. Split
 * over two lines so the snippet box never soft-wraps them.
 */
const CAPTURE_LINES: readonly string[] = [
  "// Content capture (opt-in): search queries and tool arguments ride",
  "// along on the spans. Delete these lines to send runtime events only.",
  `process.env.${QUICKSTART_CAPTURE_ENV} =`,
  `  ${quoted(QUICKSTART_CAPTURE_MODE)};`,
  "",
];

function typescriptSnippet({
  endpoint,
  serviceName,
  captureContent = false,
}: QuickstartTarget): QuickstartSnippet {
  return {
    lang: "typescript",
    install:
      "npm install @ratel-ai/sdk @opentelemetry/api @opentelemetry/sdk-node " +
      "@opentelemetry/sdk-trace-base @opentelemetry/exporter-trace-otlp-proto",
    code: [
      'import { NodeSDK } from "@opentelemetry/sdk-node";',
      'import { RatelSpanProcessor } from "@ratel-ai/sdk/otel";',
      "",
      ...(captureContent ? CAPTURE_LINES : []),
      "const sdk = new NodeSDK({",
      `  serviceName: ${quoted(serviceName)},`,
      "  spanProcessors: [",
      `    // Reads ${QUICKSTART_KEY_ENV}. Forwards gen_ai.* / ratel.* spans to`,
      "    // Ratel; any exporter you already run is left untouched.",
      // Broken across lines rather than inlined: the endpoint is long enough on
      // a real deployment that a single line soft-wraps in the snippet box,
      // leaving an unindented `}),` hanging at the left margin.
      "    new RatelSpanProcessor({",
      `      endpoint: ${quoted(endpoint)},`,
      "    }),",
      "  ],",
      "});",
      "",
      "sdk.start();",
    ].join("\n"),
  };
}

/** The OTLP path an exporter appends to `OTEL_EXPORTER_OTLP_ENDPOINT`. */
const OTLP_TRACES_PATH = "/v1/traces";

/**
 * The base address for `OTEL_EXPORTER_OTLP_ENDPOINT`: the traces URL without
 * its trailing `/v1/traces`, so the exporter's own suffix lands back on it.
 * `https://x/api/v1/traces` gives `https://x/api`, which is the same route.
 */
export function otlpBaseEndpoint(tracesEndpoint: string): string {
  const trimmed = tracesEndpoint.replace(/\/+$/, "");
  return trimmed.endsWith(OTLP_TRACES_PATH) ? trimmed.slice(0, -OTLP_TRACES_PATH.length) : trimmed;
}

/**
 * The no-SDK path: two env vars for an app that already runs an OTel SDK.
 * The header value is URL-encoded (`%20`), as the OTel spec requires.
 */
function otelSnippet({ endpoint, captureContent = false }: QuickstartTarget): QuickstartSnippet {
  return {
    lang: "otel",
    install: null,
    code: [
      "# Already running an OpenTelemetry SDK? Point its OTLP exporter here.",
      `# Traces go to ${endpoint}`,
      `export OTEL_EXPORTER_OTLP_ENDPOINT=${quoted(otlpBaseEndpoint(endpoint))}`,
      `export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$${QUICKSTART_KEY_ENV}"`,
      "export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf",
      ...(captureContent
        ? [
            "# Content capture (opt-in): prompts and tool arguments ride along.",
            `export ${QUICKSTART_CAPTURE_ENV}=${QUICKSTART_CAPTURE_MODE}`,
          ]
        : []),
    ].join("\n"),
  };
}

const PYTHON_CAPTURE_LINES: readonly string[] = [
  "# Content capture (opt-in): prompts and tool arguments ride along",
  "# on the spans. Delete this line to send runtime events only.",
  `os.environ[${quoted(QUICKSTART_CAPTURE_ENV)}] = ${quoted(QUICKSTART_CAPTURE_MODE)}`,
  "",
];

/** Plain OTel SDK with an OTLP/HTTP exporter: the Python SDK has no span processor for it. */
function pythonSnippet({
  endpoint,
  serviceName,
  captureContent = false,
}: QuickstartTarget): QuickstartSnippet {
  return {
    lang: "python",
    install: "pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http",
    code: [
      "import os",
      "",
      "from opentelemetry import trace",
      "from opentelemetry.exporter.otlp.proto.http.trace_exporter import (",
      "    OTLPSpanExporter,",
      ")",
      "from opentelemetry.sdk.resources import Resource",
      "from opentelemetry.sdk.trace import TracerProvider",
      "from opentelemetry.sdk.trace.export import BatchSpanProcessor",
      "",
      ...(captureContent ? PYTHON_CAPTURE_LINES : []),
      "exporter = OTLPSpanExporter(",
      `    endpoint=${quoted(endpoint)},`,
      `    headers={"Authorization": f"Bearer {os.environ['${QUICKSTART_KEY_ENV}']}"},`,
      ")",
      "provider = TracerProvider(",
      `    resource=Resource.create({"service.name": ${quoted(serviceName)}}),`,
      ")",
      "provider.add_span_processor(BatchSpanProcessor(exporter))",
      "trace.set_tracer_provider(provider)",
      "# Any GenAI instrumentation (OpenInference, opentelemetry-instrumentation-*)",
      "# you enable after this sends its spans here.",
    ].join("\n"),
  };
}

/**
 * One hand-rolled OTLP span — a single `chat` call with its token counts. Kept
 * as the zero-install proof that a key reaches ingest; a `202` means accepted.
 * `captureContent` does not apply: there is no instrumentation to switch on.
 * The span's times come from the shell's `date +%s` (POSIX, so macOS and Linux)
 * when the command runs, not when the page rendered: a fixed or stale time
 * lands outside Traces' recent default range and the span seems lost.
 */
function curlSnippet({ endpoint }: QuickstartTarget): QuickstartSnippet {
  return {
    lang: "curl",
    install: null,
    code: [
      `curl -X POST ${endpoint} \\`,
      `  -H "Authorization: Bearer $${QUICKSTART_KEY_ENV}" \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '{ "resourceSpans": [{ "scopeSpans": [{ "spans": [{`,
      '        "traceId": "0123456789abcdef0123456789abcdef",',
      '        "spanId": "0123456789abcdef", "name": "chat", "kind": 3,',
      `        "startTimeUnixNano": "'"$(date +%s)"'000000000",`,
      `        "endTimeUnixNano": "'"$(date +%s)"'900000000",`,
      '        "attributes": [',
      '          { "key": "gen_ai.provider.name", "value": { "stringValue": "anthropic" } },',
      '          { "key": "gen_ai.request.model", "value": { "stringValue": "claude-sonnet-4-6" } },',
      '          { "key": "gen_ai.usage.input_tokens",  "value": { "intValue": "1200" } },',
      '          { "key": "gen_ai.usage.output_tokens", "value": { "intValue": "180" } }',
      "        ] }] }] }] }'",
    ].join("\n"),
  };
}

const BUILDERS: Record<QuickstartLang, (target: QuickstartTarget) => QuickstartSnippet> = {
  otel: otelSnippet,
  typescript: typescriptSnippet,
  python: pythonSnippet,
  curl: curlSnippet,
};

/** Build one language's snippet for a project's ingest endpoint. */
export function buildQuickstart(lang: QuickstartLang, target: QuickstartTarget): QuickstartSnippet {
  return BUILDERS[lang](target);
}

/** Build every language's snippet, keyed by language, for a client component. */
export function buildQuickstartSet(
  target: QuickstartTarget,
): Record<QuickstartLang, QuickstartSnippet> {
  return {
    otel: otelSnippet(target),
    typescript: typescriptSnippet(target),
    python: pythonSnippet(target),
    curl: curlSnippet(target),
  };
}
