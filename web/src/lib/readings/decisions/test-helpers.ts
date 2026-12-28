import assert from "node:assert/strict";
import { type Config, resolveConfig } from "@/config";
import { setModelCallSink } from "@/lib/platform/model-call";
import { OPENAI_DEFAULT_BASE_URL } from "./openai";
import { DECISION_VENDORS, type DecisionVendorName } from "./vendors";

/** What a call to one vendor must be: where it goes, the model it names, and its `model_call` line. */
interface VendorCall {
  label: string;
  vendor: DecisionVendorName;
  config: Config;
  url: string;
  key: string;
  model: string;
  provider: string;
}

const KEYS = {
  OPENAI_API_KEY: "sk-openai",
  SAGE_API_KEY: "sage-1",
  TYPESAFE_API_KEY: "ts-1",
  GEMINI_API_KEY: "gem-1",
};

/** One deployment with a key per vendor, whose organizations are served by different ones. */
const VENDOR_CALLS: readonly VendorCall[] = [
  {
    label: "openai",
    vendor: "openai",
    config: resolveConfig({ env: KEYS }),
    url: `${OPENAI_DEFAULT_BASE_URL}/v1/decisions`,
    key: "sk-openai",
    model: "gpt-6-luna",
    provider: "openai",
  },
  {
    label: "openai with a model the deployment names",
    vendor: "openai",
    config: resolveConfig({ env: { ...KEYS, OPENAI_DECISIONS_MODEL: "gpt-other" } }),
    url: `${OPENAI_DEFAULT_BASE_URL}/v1/decisions`,
    key: "sk-openai",
    model: "gpt-other",
    provider: "openai",
  },
  {
    label: "levanto",
    vendor: "levanto",
    config: resolveConfig({ env: { ...KEYS, OPENAI_DECISIONS_MODEL: "gpt-other" } }),
    url: `${DECISION_VENDORS.levanto.baseUrl}/v1/systemone`,
    key: "sage-1",
    model: DECISION_VENDORS.levanto.model ?? "unset",
    provider: "levanto",
  },
  {
    label: "typesafe",
    vendor: "typesafe",
    config: resolveConfig({ env: KEYS }),
    url: `${DECISION_VENDORS.typesafe.baseUrl}/v1/systemone`,
    key: "ts-1",
    model: DECISION_VENDORS.typesafe.model ?? "unset",
    provider: "typesafe",
  },
  {
    label: "google",
    vendor: "google",
    config: resolveConfig({ env: KEYS }),
    url: `${DECISION_VENDORS.google.baseUrl}/v1beta/decisions`,
    key: "gem-1",
    model: DECISION_VENDORS.google.model ?? "unset",
    provider: "gcp.gemini",
  },
];

/**
 * A feature's question goes to the vendor that serves the organization, in that vendor's format,
 * and is logged as that vendor's. `ask` makes one call, which the vendor answers with the option
 * `choice`.
 */
export async function assertCallsServingVendor(
  feature: string,
  choice: { id: string; does: string },
  ask: (call: VendorCall, fetchImpl: typeof fetch) => Promise<void>,
): Promise<void> {
  for (const call of VENDOR_CALLS) {
    const seen: Array<{ url: string; key: string | null; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const headers = new Headers(init?.headers);
      const key =
        headers.get("x-goog-api-key") ??
        headers.get("authorization")?.replace("Bearer ", "") ??
        null;
      seen.push({ url: String(url), key, body });
      return choosing(body, choice);
    }) as typeof fetch;
    const lines: Record<string, unknown>[] = [];
    const restore = setModelCallSink({
      info: (fields) => void lines.push(fields),
      warn: (fields) => void lines.push(fields),
    });
    try {
      await ask(call, fetchImpl);
    } finally {
      restore();
    }
    assert.deepEqual(
      seen.map(({ url, key, body }) => ({ url, key, model: body.model })),
      [{ url: call.url, key: call.key, model: call.model }],
      call.label,
    );
    assert.deepEqual(
      lines.map((line) => [line.feature, line.provider, line.model, line.input_tokens]),
      [[feature, call.provider, call.model, 100]],
      call.label,
    );
  }
}

/** A fetch that replays scripted responses in order and records every request. */
export function scriptedFetch(responses: Array<Response | Error>) {
  const calls: Array<{
    url: string;
    body: Record<string, unknown>;
    headers: Record<string, string>;
  }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: init.headers as Record<string, string>,
    });
    const next = responses.shift();
    if (!next) throw new Error("unexpected call");
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** An OpenAI Decisions response choosing `choice` with the given probabilities. */
export function choiceResponse(
  choice: string,
  probabilities: Record<string, number>,
  inputTokens = 100,
): Response {
  return Response.json({
    model: "gpt-6-luna",
    answers: [
      {
        type: "choice",
        name: "tool",
        choice,
        confidence: probabilities[choice] ?? 0,
        probabilities: Object.entries(probabilities).map(([value, probability]) => ({
          value,
          probability,
        })),
      },
    ],
    usage: { input_tokens: inputTokens },
  });
}

export function refusalResponse(inputTokens = 46): Response {
  return Response.json({
    model: "gpt-6-luna",
    answers: [{ type: "refusal", name: "tool" }],
    usage: { input_tokens: inputTokens },
  });
}

export const noSleep = async () => {};

/** The answer `choice` at 0.9, in the format the request is written in. */
function choosing(
  body: Record<string, unknown>,
  { id, does }: { id: string; does: string },
): Response {
  if (Array.isArray(body.questions)) return choiceResponse(id, { [id]: 0.9 });
  // The options go as index keys, so the one meant is found by its place in the text.
  const { tool } = body.questions as { tool: { criteria: Record<string, string> } };
  const key = Object.keys(tool.criteria).find((name) => tool.criteria[name].includes(does));
  assert.ok(key, `no option says ${does}`);
  return Response.json({
    answers: {
      tool: { type: "choice", choice: key, confidence: 0.9, probabilities: { [key]: 0.9 } },
    },
    usage: { input_tokens: 100, total_input_tokens: 100 },
  });
}
