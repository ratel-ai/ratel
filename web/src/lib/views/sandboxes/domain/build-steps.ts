/**
 * What the plain output of BuildKit says about the time of the steps of a `docker build`. Pure.
 */
export type BuildStep = {
  /** The step as BuildKit names it: `[stage 2/4] RUN ...`. */
  name: string;
  seconds: number;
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
 * ran until the build stopped.
 */
export function slowestStep(output: string, elapsedS: number): BuildStep | null {
  const steps = new Map<string, { name: string; start: number; end: number | null }>();
  let clock = 0;
  for (const line of output.split("\n")) {
    const [, id, text] = LINE.exec(line.trimEnd()) ?? [];
    if (id === undefined || text === undefined) continue;
    const step = steps.get(id);
    if (!step) {
      if (text.startsWith("[")) steps.set(id, { name: text, start: clock, end: null });
      continue;
    }
    if (text === "CACHED") {
      step.end = step.start;
      continue;
    }
    const done = /^DONE (\d+(?:\.\d+)?)s$/.exec(text)?.[1];
    const at = done ?? /^(\d+\.\d+)(?: |$)/.exec(text)?.[1];
    if (at === undefined) continue;
    clock = Math.max(clock, step.start + Number(at));
    if (done !== undefined) step.end = step.start + Number(done);
  }
  const stoppedAt = Math.max(elapsedS, clock);
  let slowest: BuildStep | null = null;
  for (const { name, start, end } of steps.values()) {
    const seconds = Math.round(((end ?? stoppedAt) - start) * 10) / 10;
    if (seconds > (slowest?.seconds ?? 0)) {
      slowest = { name: name.slice(0, MAX_NAME_CHARS), seconds, ended: end !== null };
    }
  }
  return slowest;
}

/** `14 min 3 s`. */
export function durationText(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes === 0) return `${rest} s`;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
