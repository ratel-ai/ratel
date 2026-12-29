/**
 * What the plain output of BuildKit says about the time of the steps of a `docker build`. Pure.
 */
export type BuildStep = {
  /** The step as BuildKit names it: `[stage 2/4] RUN ...`, `FROM ...` or `exporting to image`. */
  name: string;
  /** Null when the output does not show it, because its start is cut. */
  seconds: number | null;
  /** False: the build stopped while the step ran. */
  ended: boolean;
};

const MAX_NAME_CHARS = 160;
/** `#12 [stage 2/4] RUN x`, `#12 3.456 output`, `#12 DONE 3.5s`, `#12 CACHED`. */
const LINE = /^#(\d+) (.+)$/;

/**
 * The step that took the most time, or null when no step shows. `elapsedS` is the time of the
 * whole build. The output has no clock: it gives the time of each line from the start of its own
 * step. So a step starts at the latest time that the lines before it show, and a step with no end
 * ran until the build stopped. With the start of the output cut no time is known: then it is the
 * last step that still ran.
 */
export function slowestStep(output: string, elapsedS: number): BuildStep | null {
  const steps = new Map<string, { name: string; start: number; end: number | null }>();
  let clock = 0;
  let whole: boolean | null = null;
  for (const line of output.split("\n")) {
    const [, id, text] = LINE.exec(line.trimEnd()) ?? [];
    if (id === undefined || text === undefined) continue;
    whole ??= id === "0" || id === "1";
    // The line of the builder itself.
    if (id === "0") continue;
    const at = /^(?:DONE )?(\d+\.\d+)(?:s$| |$)/.exec(text)?.[1];
    const step = steps.get(id);
    if (!step) {
      // The first line of a step is its name. After a cut it can be a line of its output.
      if (at === undefined && (whole || text.startsWith("["))) {
        steps.set(id, { name: text, start: clock, end: null });
      }
    } else if (text === step.name) {
      // The name comes again when the output goes back to a step. A download goes on after a DONE.
      step.end = null;
    } else if (text === "CACHED") {
      step.end = step.start;
    } else if (at !== undefined) {
      clock = Math.max(clock, step.start + Number(at));
      if (text.startsWith("DONE ")) step.end = step.start + Number(at);
    }
  }
  if (!whole) {
    const last = [...steps.values()].findLast(({ end }) => end === null);
    return last ? { name: shortName(last.name), seconds: null, ended: false } : null;
  }
  const stoppedAt = Math.max(elapsedS, clock);
  let slowest: (BuildStep & { seconds: number }) | null = null;
  for (const { name, start, end } of steps.values()) {
    const seconds = Math.round(((end ?? stoppedAt) - start) * 10) / 10;
    if (seconds > (slowest?.seconds ?? 0)) {
      slowest = { name: shortName(name), seconds, ended: end !== null };
    }
  }
  return slowest;
}

function shortName(name: string): string {
  return name.replace(/@sha256:[0-9a-f]+/g, "").slice(0, MAX_NAME_CHARS);
}

/** `14 min 3 s`. */
export function durationText(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes === 0) return `${rest} s`;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
