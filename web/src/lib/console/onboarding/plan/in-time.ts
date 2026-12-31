/** How long a part of the edition may take: then the onboarding goes on without it. */
export const EDITION_TIMEOUT_MS = 3_000;

/** The answer of a part of the edition, or an error when it does not come in time. */
export async function inTime<T>(work: Promise<T>, ms = EDITION_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer in time")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
