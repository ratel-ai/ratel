/**
 * SHA-256 in plain TypeScript. The browser has no synchronous digest, and the settings preview
 * runs the code that ingest runs, so both use this one. The preview hashes with a fixed salt (a
 * project's salt stays on the server): its tokens have the form of the stored ones, not their
 * characters. It runs once per finding, not per byte of telemetry.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function digest(input: Uint8Array): Uint32Array {
  const padded = new Uint8Array((((input.length + 8) >> 6) + 1) << 6);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(input.length / 0x20000000));
  view.setUint32(padded.length - 4, (input.length << 3) >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return h;
}

export function sha256Hex(text: string): string {
  let hex = "";
  for (const word of digest(new TextEncoder().encode(text))) {
    hex += word.toString(16).padStart(8, "0");
  }
  return hex;
}

/** The digest of bytes, as bytes: what a base 58 address checks itself with. */
export function sha256Bytes(input: Uint8Array): Uint8Array {
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  digest(input).forEach((word, i) => {
    view.setUint32(i * 4, word);
  });
  return out;
}

const BLOCK = 64;

/**
 * HMAC-SHA-256 (RFC 2104) as hex: a digest that only a holder of the key can make. A hashed token
 * of a value is one, so that a copy of the database alone cannot confirm a guessed email.
 */
export function hmacSha256Hex(key: string, text: string): string {
  const encoder = new TextEncoder();
  const raw = encoder.encode(key);
  const secret: Uint8Array = raw.length > BLOCK ? sha256Bytes(raw) : raw;
  const inner = new Uint8Array(BLOCK);
  const outer = new Uint8Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    inner[i] = (secret[i] ?? 0) ^ 0x36;
    outer[i] = (secret[i] ?? 0) ^ 0x5c;
  }
  const message = encoder.encode(text);
  const first = new Uint8Array(BLOCK + message.length);
  first.set(inner);
  first.set(message, BLOCK);
  const second = new Uint8Array(BLOCK + 32);
  second.set(outer);
  second.set(sha256Bytes(first), BLOCK);
  let hex = "";
  for (const byte of sha256Bytes(second)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/**
 * The key of a project's hashed tokens: the deployment's secret, bound to the project's salt.
 * The salt is in the database; the secret is not, so neither alone makes a token. Null without a
 * secret: no token is made, and each value is its label.
 */
export function piiHashKey(projectSalt: string, secret: string | null): string | null {
  return secret === null ? null : hmacSha256Hex(secret, `ratel-pii\u0000${projectSalt}`);
}
