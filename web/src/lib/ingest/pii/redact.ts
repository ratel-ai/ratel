import { PII_TYPE_IDS, piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import { type Collector, createCollector } from "@/lib/ingest/pii/collect";
import { findCustom, isAllowed } from "@/lib/ingest/pii/custom-rules";
import { detectWithRules, ruleDetector } from "@/lib/ingest/pii/detect-rules";
import { maskFinding, maskIdentityFinding } from "@/lib/ingest/pii/mask";
import { mergeFindings } from "@/lib/ingest/pii/merge";
import { findRepeats, type Repeats, repeatsOf } from "@/lib/ingest/pii/repeats";
import { fieldNameType } from "@/lib/ingest/pii/rules/field-names";
import {
  CUSTOM_TYPE,
  type Detection,
  type FindingType,
  type PiiDetector,
  PiiDetectorUnavailableError,
  type PiiFinding,
  type PiiPolicy,
  REDACTION_FAILED,
  type Segment,
} from "@/lib/ingest/pii/types";

/**
 * The redaction pipeline over collected segments: detect, merge, mask, write back. Safe for the
 * browser: the settings preview runs `previewRedaction` on the page, with the rules ingest runs.
 *
 * A value that one text gives away is masked in every text of the batch (`repeats.ts`), so nothing
 * is written before all of it is detected.
 *
 * It fails closed per value. When a detector cannot answer for a segment, the whole value becomes
 * `REDACTION_FAILED`: the original is never written back, and the rest of the batch is kept.
 * Only `PiiDetectorUnavailableError` stops the batch, so that the queue delivers it again.
 */

export interface RedactionOutcome {
  /** Findings masked, per type; a project's own rules count as `CUSTOM`. No value is kept. */
  counts: Map<FindingType, number>;
  /** Values replaced whole because they could not be checked. */
  failed: number;
  errors: unknown[];
}

export interface RedactOptions {
  /** In order. The rules alone when absent. */
  detectors?: readonly PiiDetector[];
  /** Called between chunks, so that a long batch gives the process back. */
  pause?: () => Promise<void> | void;
}

/** Text per detector call. Small enough to pause often, large enough to batch a remote call. */
const CHUNK_CHARS = 64_000;

/** How a part of a found value is masked, whatever the project's style: no part, no token. */
const LABEL_ONLY = { style: "label", salt: "" } as const;

/**
 * What is found in the name of a field: a long token in every style, so that two names are still
 * two names. A credential is its label, as everywhere: a token of a key lets a reader test a guess.
 */
function maskKeyFinding(finding: PiiFinding, original: string, policy: PiiPolicy): string {
  if (finding.type !== CUSTOM_TYPE && piiTypeInfo(finding.type).group === "secret") {
    return maskFinding(finding, original, LABEL_ONLY);
  }
  return maskIdentityFinding(finding, original, policy);
}

type Wrap = (
  finding: Pick<PiiFinding, "type" | "label">,
  masked: string,
  original: string,
) => string;

function emptyOutcome(): RedactionOutcome {
  return { counts: new Map(), failed: 0, errors: [] };
}

/** One segment's text with its findings masked. A value the project keeps readable is left. */
function maskSegment(
  segment: Segment,
  findings: readonly PiiFinding[],
  policy: PiiPolicy,
  outcome: RedactionOutcome,
  wrap?: Wrap,
): { text: string; count: number } {
  const { text } = segment;
  const kept = policy.custom?.allow.size
    ? findings.filter(
        (finding) => !isAllowed(text.slice(finding.start, finding.end), policy.custom),
      )
    : findings;
  const merged = mergeFindings(kept, text);
  if (merged.length === 0) return { text, count: 0 };
  const count = (type: FindingType) =>
    outcome.counts.set(type, (outcome.counts.get(type) ?? 0) + 1);
  if (segment.identity) {
    const best = [...merged].sort((a, b) => b.confidence - a.confidence)[0];
    count(best.type);
    const masked = maskIdentityFinding(best, text, policy);
    return { text: wrap ? wrap(best, masked, text) : masked, count: 1 };
  }
  let out = "";
  let at = 0;
  for (const finding of merged) {
    const original = text.slice(finding.start, finding.end);
    const masked = segment.asKey
      ? maskKeyFinding(finding, original, policy)
      : maskFinding(finding, original, finding.clipped ? LABEL_ONLY : policy);
    out += text.slice(at, finding.start) + (wrap ? wrap(finding, masked, original) : masked);
    at = finding.end;
    count(finding.type);
  }
  return { text: out + text.slice(at), count: merged.length };
}

/**
 * A span's own number under a name that says nothing personal: its tokens, its cost, its
 * duration. When a detector fails it stays as it is, so that the trace keeps them. A number under
 * a name that does say something (`card_number`, `user.phone`, a field the project named) is
 * replaced as any other value.
 */
function isPlainNumber(segment: Segment, policy: PiiPolicy): boolean {
  if (!segment.numeric || !segment.topLevel || segment.key === null) return false;
  try {
    const named = fieldNameType(segment.key);
    if (named !== null && named !== "SECRET") return false;
    return !policy.custom || findCustom(segment, policy.custom).length === 0;
  } catch {
    return false;
  }
}

/** Stores one segment's result from every detector's answer for it. */
function settle(
  collector: Collector,
  index: number,
  detections: readonly Detection[],
  repeats: Repeats,
  policy: PiiPolicy,
  outcome: RedactionOutcome,
  wrap?: Wrap,
): void {
  const segment = collector.segments[index];
  if (segment.tooDeep) {
    outcome.failed++;
    collector.result(index, REDACTION_FAILED, 1);
    return;
  }
  const findings: PiiFinding[] = [];
  for (const detection of detections) {
    if (Array.isArray(detection)) {
      for (const finding of detection as readonly PiiFinding[]) findings.push(finding);
      continue;
    }
    outcome.errors.push((detection as { error: unknown }).error);
    if (isPlainNumber(segment, policy)) return;
    outcome.failed++;
    collector.result(index, REDACTION_FAILED, 1);
    return;
  }
  for (const finding of findRepeats(segment, repeats)) findings.push(finding);
  const masked = maskSegment(segment, findings, policy, outcome, wrap);
  if (masked.count > 0) collector.result(index, masked.text, masked.count);
}

/** The rules over everything collected, at once. For the preview and for small values. */
export function redactCollectedSync(
  collector: Collector,
  policy: PiiPolicy,
  wrap?: Wrap,
): RedactionOutcome {
  const outcome = emptyOutcome();
  const detections = detectWithRules(collector.segments, policy).map((detection) => [detection]);
  const repeats = repeatsOf(collector.segments, detections);
  for (let i = 0; i < detections.length; i++) {
    settle(collector, i, detections[i], repeats, policy, outcome, wrap);
  }
  return outcome;
}

/** Every detector over everything collected, in chunks. */
export async function redactCollected(
  collector: Collector,
  policy: PiiPolicy,
  options: RedactOptions = {},
): Promise<RedactionOutcome> {
  const detectors = options.detectors ?? [ruleDetector];
  const outcome = emptyOutcome();
  const { segments } = collector;
  /** Every detector's answer for each segment. */
  const found: Detection[][] = [];
  const chunks: [start: number, end: number][] = [];
  for (let start = 0; start < segments.length; ) {
    let end = start;
    for (let chars = 0; end < segments.length && chars < CHUNK_CHARS; end++) {
      chars += segments[end].text.length;
    }
    chunks.push([start, end]);
    start = end;
  }
  for (const [start, end] of chunks) {
    const chunk = segments.slice(start, end);
    const answers: Detection[][] = [];
    for (const detector of detectors) {
      try {
        const detections = await detector.detect(chunk, policy);
        if (detections.length !== chunk.length) throw new Error("one answer per segment");
        answers.push(detections);
      } catch (error) {
        if (error instanceof PiiDetectorUnavailableError) throw error;
        answers.push(chunk.map(() => ({ error })));
      }
    }
    chunk.forEach((_, i) => {
      found.push(answers.map((detections) => detections[i]));
    });
    await options.pause?.();
  }
  const repeats = repeatsOf(segments, found);
  for (const [start, end] of chunks) {
    for (let i = start; i < end; i++) settle(collector, i, found[i], repeats, policy, outcome);
    if (end < segments.length) await options.pause?.();
  }
  return outcome;
}

/** One text, masked. JSON in it is opened, as at ingest. */
export function redactText(text: string, policy: PiiPolicy): string {
  let out = text;
  const collector = createCollector();
  collector.text(text, (masked) => {
    out = masked;
  });
  redactCollectedSync(collector, policy);
  collector.finish();
  return out;
}

export interface PreviewPart {
  text: string;
  /** Set when this part stands for a found value. */
  type?: FindingType;
  /** The label of a project's own rule, when `type` is `CUSTOM`. */
  label?: string;
  /** The text this part stands for, when it stands for a found value. */
  original?: string;
}

export interface RedactionPreview {
  /** The masked text, cut where a found value was. */
  parts: PreviewPart[];
  /** Per type, in list order, a project's own rules last: only types that were found. */
  counts: { type: FindingType; count: number }[];
}

// Private-use characters: they do not occur in text, and JSON encoding keeps them as they are.
const OPEN = "\uE000";
const SPLIT = "\uE001";
const CLOSE = "\uE002";
const MARKED = /\uE000(\d+):(\d+)\uE001([^\uE000-\uE002]*)\uE002/g;
const OUR_MARKS = /[\uE000-\uE002]/g;
/** Every type the preview can mark, by number: the built-in ones, then a project's own. */
const MARK_TYPES: readonly FindingType[] = [...PII_TYPE_IDS, CUSTOM_TYPE];

/** What the settings page shows next to the original: the masked text, with each value marked. */
export function previewRedaction(text: string, policy: PiiPolicy): RedactionPreview {
  // Marks that are already in the text would be read as ours.
  const clean = text.replace(OUR_MARKS, "");
  let masked = clean;
  const collector = createCollector();
  collector.text(clean, (next) => {
    masked = next;
  });
  // What each mark stands for, by its number: kept beside the text, so that JSON encoding of the
  // text around it cannot change it.
  const found: { label?: string; original: string }[] = [];
  const outcome = redactCollectedSync(collector, policy, (finding, value, original) => {
    const kind = MARK_TYPES.indexOf(finding.type);
    const at =
      found.push({ ...(finding.label === undefined ? {} : { label: finding.label }), original }) -
      1;
    return `${OPEN}${kind}:${at}${SPLIT}${value}${CLOSE}`;
  });
  collector.finish();

  const parts: PreviewPart[] = [];
  let at = 0;
  for (const match of masked.matchAll(MARKED)) {
    const index = match.index ?? 0;
    if (index > at) parts.push({ text: masked.slice(at, index) });
    const mark = found[Number(match[2])];
    parts.push({
      text: match[3],
      type: MARK_TYPES[Number(match[1])],
      ...(mark?.label === undefined ? {} : { label: mark.label }),
      ...(mark ? { original: mark.original } : {}),
    });
    at = index + match[0].length;
  }
  if (at < masked.length) parts.push({ text: masked.slice(at) });
  return {
    parts,
    counts: MARK_TYPES.flatMap((type) => {
      const count = outcome.counts.get(type);
      return count ? [{ type, count }] : [];
    }),
  };
}
