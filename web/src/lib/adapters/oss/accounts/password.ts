import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/** The shortest password an account may have. */
export const MIN_PASSWORD_LENGTH = 12;

// scrypt with N=2^15, r=8, p=1: about 32 MB and 50-100 ms per check, OWASP's floor.
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const MAX_MEM = 64 * 1024 * 1024;

/**
 * A queue that runs at most `max` jobs at once; the others wait their turn. Exported for its test.
 */
export function createGate(max: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async function gate<T>(job: () => Promise<T>): Promise<T> {
    // A job that waits is given its slot by the job that ends: the slot is never free in
    // between, so a job that arrives then cannot take it too.
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

// scrypt runs on Node's thread pool (4 threads by default), which file and DNS work share. A
// flood of sign-ins waits here for two of them, so the rest of the app keeps the other two.
const passwordSlot = createGate(2);

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return passwordSlot(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        scrypt(password, salt, KEY_LENGTH, { N: n, r, p, maxmem: MAX_MEM }, (error, key) =>
          error ? reject(error) : resolve(key),
        );
      }),
  );
}

/** `scrypt$N$r$p$salt$key`, salt and key in base64url. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P);
  return ["scrypt", N, R, P, salt.toString("base64url"), key.toString("base64url")].join("$");
}

/** Whether `password` matches a hash from `hashPassword`. False for a malformed hash. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const expected = Buffer.from(key, "base64url");
  const actual = await derive(
    password,
    Buffer.from(salt, "base64url"),
    Number(n),
    Number(r),
    Number(p),
  ).catch(() => null);
  return actual !== null && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * A hash no password matches, checked when the email is unknown so that a wrong email takes as
 * long as a wrong password.
 */
export const DUMMY_HASH =
  "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** A new random token for a cookie or a setup link: 32 bytes in base64url. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** What the database keeps of a token. */
export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
