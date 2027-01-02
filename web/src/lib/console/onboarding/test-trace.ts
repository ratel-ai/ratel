/**
 * "Send a test" on the traces card of the setup: one model-call span sent the way an agent sends it,
 * over HTTP to this install's public traces address, with a project key. It proves the key, the
 * address (BASE_URL) and whatever proxy sits in front, and tells the exact failure when one fails.
 *
 * The console never holds a key's plaintext (keys are stored hashed), so the send issues an
 * ingest-only key that expires within minutes and revokes it once the request is answered.
 * Pure orchestration with its effects passed in; the server action wires the real ones.
 */

/** Marks the test span, so a reader can tell it from the agent's own. */
export const TEST_TRACE_ATTRIBUTE = "ratel.test_trace";

/** The name the short-lived key carries in the key list while it exists. */
export const TEST_TRACE_KEY_NAME = "Console test trace";

/** How long the key lives if its revoke never runs. */
export const TEST_TRACE_KEY_TTL_MS = 10 * 60 * 1000;

/** How long the send waits for an answer. */
export const TEST_TRACE_TIMEOUT_MS = 20_000;

export interface TestTraceIds {
  traceId: string;
  spanId: string;
}

type Attribute = { key: string; value: Record<string, string | boolean> };

const str = (key: string, value: string): Attribute => ({ key, value: { stringValue: value } });
const int = (key: string, value: number): Attribute => ({
  key,
  value: { intValue: String(value) },
});

function unixNano(at: Date): string {
  return `${BigInt(at.getTime()) * BigInt(1_000_000)}`;
}

/** One `chat` span with the gen_ai attributes a model call needs, as OTLP/JSON. */
export function buildTestTraceBody(input: {
  serviceName: string;
  now: Date;
  ids: TestTraceIds;
}): Record<string, unknown> {
  const end = input.now;
  const start = new Date(end.getTime() - 1_200);
  return {
    resourceSpans: [
      {
        resource: { attributes: [str("service.name", input.serviceName)] },
        scopeSpans: [
          {
            scope: { name: "ratel-console" },
            spans: [
              {
                traceId: input.ids.traceId,
                spanId: input.ids.spanId,
                name: "chat test-model",
                kind: 3,
                startTimeUnixNano: unixNano(start),
                endTimeUnixNano: unixNano(end),
                attributes: [
                  str("gen_ai.operation.name", "chat"),
                  str("gen_ai.provider.name", "ratel-test"),
                  str("gen_ai.request.model", "test-model"),
                  int("gen_ai.usage.input_tokens", 12),
                  int("gen_ai.usage.output_tokens", 3),
                  { key: TEST_TRACE_ATTRIBUTE, value: { boolValue: true } },
                ],
                status: { code: 1 },
              },
            ],
          },
        ],
      },
    ],
  };
}

export type TestTraceResult = { ok: true; message: string } | { ok: false; message: string };

/** What an answer from the traces address means, in words a person can act on. */
export function describeTestTraceAnswer(
  endpoint: string,
  status: number,
  body: string,
): TestTraceResult {
  if (status >= 200 && status < 300) {
    return {
      ok: true,
      message: `Sent. ${endpoint} answered ${status}; the trace shows in a few seconds.`,
    };
  }
  const detail = excerpt(body);
  const said = detail ? `: ${detail}` : "";
  if (status === 401 || status === 403) {
    return {
      ok: false,
      message: `${endpoint} refused the key (${status})${said}. A proxy in front may drop the Authorization header.`,
    };
  }
  if (status === 404 || status === 405) {
    return {
      ok: false,
      message: `${endpoint} answered ${status}${said}. BASE_URL may point at another app, or a proxy does not pass /v1/traces through.`,
    };
  }
  if (status === 413) {
    return {
      ok: false,
      message: `${endpoint} answered 413${said}. A proxy in front limits the body size below 4 MB.`,
    };
  }
  return { ok: false, message: `${endpoint} answered ${status}${said}.` };
}

/** Why the request never got an answer: the error's code, and what to check. */
export function describeTestTraceNetworkError(endpoint: string, err: unknown): TestTraceResult {
  const code = errorCode(err);
  const reason = code ?? (err instanceof Error ? err.message : String(err));
  const hint =
    code === "ENOTFOUND" || code === "EAI_AGAIN"
      ? "The host in BASE_URL does not resolve from this server."
      : code === "ECONNREFUSED"
        ? "Nothing listens at that address and port. Check BASE_URL."
        : code === "TimeoutError" || code === "ETIMEDOUT"
          ? "No answer in time. A firewall or proxy may hold the request."
          : code?.startsWith("ERR_TLS") || code?.includes("CERT")
            ? "The TLS certificate is not trusted from this server."
            : "Check BASE_URL and the proxy in front of this install.";
  return { ok: false, message: `Could not reach ${endpoint} (${reason}). ${hint}` };
}

function errorCode(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  if (err.name === "TimeoutError" || err.name === "AbortError") return "TimeoutError";
  const cause = (err as { cause?: unknown }).cause;
  for (const candidate of [cause, err]) {
    if (typeof candidate === "object" && candidate !== null && "code" in candidate) {
      const code = (candidate as { code: unknown }).code;
      if (typeof code === "string") return code;
    }
  }
  return null;
}

function excerpt(body: string): string {
  const text = body.trim();
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      return String((parsed as { error: unknown }).error).slice(0, 200);
    }
  } catch {
    // Not JSON: the text as it came.
  }
  return text.slice(0, 200);
}

export interface SendTestTraceDeps {
  /** The traces address the snippets name: `${BASE_URL}/v1/traces`. */
  endpoint: string;
  serviceName: string;
  now: () => Date;
  ids: () => TestTraceIds;
  /** Issue the short-lived ingest-only key; its id and plaintext. */
  issueKey: (expiresAt: Date) => Promise<{ id: string; plaintext: string }>;
  revokeKey: (id: string) => Promise<void>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

/** Issue a key, send the span with it, revoke the key whatever happened, and say how it went. */
export async function sendTestTrace(deps: SendTestTraceDeps): Promise<TestTraceResult> {
  const now = deps.now();
  const key = await deps.issueKey(new Date(now.getTime() + TEST_TRACE_KEY_TTL_MS));
  try {
    const body = JSON.stringify(
      buildTestTraceBody({ serviceName: deps.serviceName, now, ids: deps.ids() }),
    );
    let response: Response;
    try {
      response = await deps.fetch(deps.endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${key.plaintext}`, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(TEST_TRACE_TIMEOUT_MS),
        redirect: "manual",
      });
    } catch (err) {
      return describeTestTraceNetworkError(deps.endpoint, err);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      return {
        ok: false,
        message: `${deps.endpoint} redirected (${response.status})${location ? ` to ${location}` : ""}. Set BASE_URL to the address the app is served at, so agents post straight to it.`,
      };
    }
    return describeTestTraceAnswer(deps.endpoint, response.status, await response.text());
  } finally {
    await deps.revokeKey(key.id);
  }
}
