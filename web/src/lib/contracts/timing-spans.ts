import { type Attributes, type Span, SpanStatusCode, type Tracer, trace } from "@opentelemetry/api";
import { getConfig } from "@/config";
import { controlFlowDigest } from "@/lib/contracts/next-control-flow";

/**
 * Timing spans: `timed(name, work)` runs `work` inside a span named `name` on the process's
 * tracer, so a console page shows in APM (server traces, `lib/platform/otel/server-traces.ts`) where it spends
 * its time before and while it streams. The span opens under the active one (the request's), so
 * the marks of one page nest under its request. Without a registered tracer provider the work
 * runs untraced and nothing leaves the process.
 *
 * In development (or with `logging.perfSpans`, RATEL_PERF_LOG) each mark also prints one line,
 * `[perf] console.scope 12.3 ms` and its attributes, to the server's output.
 *
 * Names and attributes are code identifiers, ids and numbers only, never customer text: a name
 * or a string attribute that does not look like an identifier is dropped, and a failure records
 * the error's type, never its message.
 */

/** The instrumentation scope of timing spans. */
export const PERF_TRACER = "ratel/perf";

/** A string attribute kept on a span: an identifier, a key or an id, nothing with spaces. */
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,80}$/;
/** A span name: lower-case dotted words (`console.scope`, `overview.layout`). */
const SPAN_NAME = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
/** What a name that is not one becomes. */
export const UNNAMED_SPAN = "perf.unnamed";

export type TimedAttributes = Readonly<Record<string, string | number | boolean>>;

export type TimedOptions = {
  attributes?: TimedAttributes;
  /** The tracer to open the span on; the {@link PERF_TRACER} one by default (tests hand one). */
  tracer?: Tracer;
};

/** Where the printout goes; stdout by default, a test's own otherwise. */
export type PerfPrinter = (line: string) => void;

let printer: PerfPrinter | undefined;
let printOverride: boolean | undefined;

/** Runs `work` inside the span `name` and returns what it returns; its failure is rethrown. */
export async function timed<T>(
  name: string,
  work: (span: Span) => Promise<T> | T,
  { attributes, tracer = trace.getTracer(PERF_TRACER) }: TimedOptions = {},
): Promise<T> {
  const spanName = SPAN_NAME.test(name) ? name : UNNAMED_SPAN;
  const kept = safeAttributes(attributes);
  const started = performance.now();
  return tracer.startActiveSpan(spanName, { attributes: kept }, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      recordFailure(span, error);
      throw error;
    } finally {
      span.end();
      if (printEnabled()) print(perfLine(spanName, performance.now() - started, kept));
    }
  });
}

/** The attributes kept: numbers, booleans and identifier-like strings. */
export function safeAttributes(attributes: TimedAttributes | undefined): Attributes {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (!IDENTIFIER.test(key)) continue;
    if (typeof value === "string" && !IDENTIFIER.test(value)) continue;
    kept[key] = value;
  }
  return kept;
}

/**
 * Whether marks print: `logging.perfSpans` when it is set, else in development only.
 */
export function perfPrintEnabled(
  configured: boolean | undefined = getConfig().logging.perfSpans,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return configured ?? nodeEnv === "development";
}

/** Tests only: where the printout goes, and whether it prints. Returns the restore. */
export function setPerfPrinter(next: PerfPrinter | undefined, enabled?: boolean): () => void {
  const previous = { printer, printOverride };
  printer = next;
  printOverride = enabled;
  return () => {
    printer = previous.printer;
    printOverride = previous.printOverride;
  };
}

/**
 * `[perf] console.scope 12.3 ms`, then the span's own attributes, if any:
 * `[perf] flag.enabled 0.4 ms flag.key=evalGate flag.subject=organization:…`.
 */
export function perfLine(name: string, ms: number, attributes: Attributes = {}): string {
  const tail = Object.entries(attributes)
    .map(([key, value]) => ` ${key}=${value}`)
    .join("");
  return `[perf] ${name} ${ms.toFixed(1)} ms${tail}`;
}

function printEnabled(): boolean {
  if (printOverride !== undefined) return printOverride;
  try {
    return perfPrintEnabled();
  } catch {
    return false;
  }
}

function print(line: string): void {
  if (printer) {
    printer(line);
    return;
  }
  if (typeof process !== "undefined" && process.stdout?.write) process.stdout.write(`${line}\n`);
}

/**
 * What Next throws as control flow (`redirect()`, `notFound()`, the end of a prerender) is recorded
 * as the outcome. Anything else is an error, recorded by its type.
 */
function recordFailure(span: Span, error: unknown): void {
  const digest = controlFlowDigest(error);
  if (digest !== undefined) {
    span.setAttribute("perf.outcome", digest.split(";")[0] ?? "NEXT");
    return;
  }
  span.setAttribute("error.type", errorType(error));
  span.setStatus({ code: SpanStatusCode.ERROR });
}

function errorType(error: unknown): string {
  if (error instanceof Error) return error.constructor.name || error.name || "Error";
  return typeof error;
}
