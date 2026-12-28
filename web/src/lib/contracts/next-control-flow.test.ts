import assert from "node:assert/strict";
import { test } from "node:test";
import { type Span, SpanStatusCode, type Tracer } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { DynamicServerError } from "next/dist/client/components/hooks-server-context";
import { abortOnSynchronousPlatformIOAccess } from "next/dist/server/app-render/dynamic-rendering";
import { makeDynamicHangingPromise } from "next/dist/server/dynamic-rendering-utils";
import { BailoutToCSRError } from "next/dist/shared/lib/lazy-dynamic/bailout-to-csr";
import { notFound, redirect, unstable_rethrow } from "next/navigation";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import { controlFlowDigest } from "@/lib/contracts/next-control-flow";
import { setPerfPrinter, timed } from "@/lib/contracts/timing-spans";

// Next's own errors, never copies of their digests: an upgrade of Next that renames one, or that
// stops treating it as control flow, fails here.

type Signal = { raise: () => unknown; digest: string; perfOutcome?: string };

const SIGNALS: Record<string, Signal> = {
  "connection() when the prerender ends": {
    raise: () => makeDynamicHangingPromise(AbortSignal.abort(), "/project/[id]", "`connection()`"),
    digest: "HANGING_PROMISE_REJECTION",
  },
  "dynamic server usage": {
    raise: () => {
      throw new DynamicServerError("cookies");
    },
    digest: "DYNAMIC_SERVER_USAGE",
  },
  "bail-out to client rendering": {
    raise: () => {
      throw new BailoutToCSRError("useSearchParams()");
    },
    digest: "BAILOUT_TO_CLIENT_SIDE_RENDERING",
  },
  "interrupted prerender": {
    raise: () => {
      const controller = new AbortController();
      const store = { controller, dynamicTracking: null } as never;
      abortOnSynchronousPlatformIOAccess("/x", "`Date.now()`", new Error("stack"), store);
      throw controller.signal.reason;
    },
    digest: "NEXT_PRERENDER_INTERRUPTED",
  },
  "redirect()": {
    raise: () => redirect("/org/acme"),
    digest: "NEXT_REDIRECT;replace;/org/acme;307;",
    perfOutcome: "NEXT_REDIRECT",
  },
  "notFound()": {
    raise: () => notFound(),
    digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    perfOutcome: "NEXT_HTTP_ERROR_FALLBACK",
  },
};

class QueryError extends Error {}
const FAILURES: Record<string, unknown> = {
  "an error": new QueryError("customer text"),
  // React and Next give a real error a hash as its digest.
  "an error with a hashed digest": Object.assign(new QueryError("x"), { digest: "2338213431" }),
  "an error whose digest only starts like a signal": Object.assign(new QueryError("x"), {
    digest: "HANGING_PROMISE_REJECTION_COUNT",
  }),
};

type Helper = (work: (span: Span) => Promise<unknown>, tracer: Tracer) => Promise<unknown>;
const HELPERS: Record<string, { run: Helper; outcome: string }> = {
  timed: {
    run: (work, tracer) => timed("ee.gate.auth", work, { tracer }),
    outcome: "perf.outcome",
  },
  withFeatureSpan: {
    run: (work, tracer) => withFeatureSpan("flags", "evaluate", work, { tracer }),
    outcome: "feature.outcome",
  },
};

setPerfPrinter(() => {}, false);

for (const [helper, { run, outcome }] of Object.entries(HELPERS)) {
  for (const [name, signal] of Object.entries(SIGNALS)) {
    test(`${helper}: ${name} is the span's outcome, not an error, and is rethrown as it is`, async () => {
      const error = await rejection(async () => signal.raise());
      const { span, thrown } = await record(run, error);
      assert.equal(thrown, error);
      assert.equal(span?.status.code, SpanStatusCode.UNSET);
      assert.equal(span?.attributes["error.type"], undefined);
      const expected = helper === "timed" ? (signal.perfOutcome ?? signal.digest) : signal.digest;
      assert.equal(span?.attributes[outcome], expected);
    });
  }

  for (const [name, error] of Object.entries(FAILURES)) {
    test(`${helper}: ${name} is still an error, and is rethrown as it is`, async () => {
      const { span, thrown } = await record(run, error);
      assert.equal(thrown, error);
      assert.equal(span?.status.code, SpanStatusCode.ERROR);
      assert.equal(span?.attributes["error.type"], "QueryError");
      assert.equal(span?.attributes[outcome], undefined);
    });
  }
}

test("the check agrees with Next's unstable_rethrow on each signal and each failure", async () => {
  for (const signal of Object.values(SIGNALS)) {
    const error = await rejection(async () => signal.raise());
    assert.throws(() => unstable_rethrow(error));
    assert.equal(controlFlowDigest(error), signal.digest);
  }
  for (const error of [...Object.values(FAILURES), null, undefined, "text", { digest: 7 }]) {
    assert.doesNotThrow(() => unstable_rethrow(error));
    assert.equal(controlFlowDigest(error), undefined);
  }
});

async function record(run: Helper, error: unknown) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const thrown = await rejection(() =>
    run(async () => {
      throw error;
    }, provider.getTracer("test")),
  );
  return { span: exporter.getFinishedSpans()[0], thrown };
}

async function rejection(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  return assert.fail("the work did not reject");
}
