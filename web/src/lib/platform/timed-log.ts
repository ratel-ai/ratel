import { getLogger } from "@/lib/platform/logger";

type Fields = Record<string, unknown>;

export interface TimedLogDeps {
  info: (fields: Fields, message: string) => void;
  error: (fields: Fields, message: string) => void;
  now: () => number;
}

const logger = getLogger("console/timed");
const defaultDeps: TimedLogDeps = {
  info: (fields, message) => logger.info(fields, message),
  error: (fields, message) => logger.error(fields, message),
  now: () => performance.now(),
};

/**
 * Runs `work` and logs one line about it: `message` with `fields`, the fields of `outcome` of its
 * value, `status` (`ok` or `error`) and `duration_ms`. An error is logged at error level with the
 * error, then thrown again. The log context of the request adds the organization and the project.
 * Give it no user data: no query text, no names.
 */
export async function logTimed<T>(
  message: string,
  fields: Fields,
  work: () => Promise<T>,
  outcome?: (value: T) => Fields,
  deps: TimedLogDeps = defaultDeps,
): Promise<T> {
  const started = deps.now();
  let value: T;
  try {
    value = await work();
  } catch (error) {
    deps.error(
      { ...fields, status: "error", duration_ms: Math.round(deps.now() - started), err: error },
      message,
    );
    throw error;
  }
  deps.info(
    {
      ...fields,
      ...outcome?.(value),
      status: "ok",
      duration_ms: Math.round(deps.now() - started),
    },
    message,
  );
  return value;
}
