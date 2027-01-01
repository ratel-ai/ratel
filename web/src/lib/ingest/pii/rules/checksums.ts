/**
 * Check digits and format checks for the pattern rules. A pattern says "this looks like one"; a
 * check here says "this can be one". None of them proves that a number belongs to a person: one
 * random number in ten passes a mod-10 check, so a digit-only ID also needs a context word unless
 * the project asks for Strict.
 */

import { sha256Bytes } from "@/lib/ingest/pii/hash";

const digits = (text: string) => text.replace(/\D/g, "");
const repeated = (text: string) => /^(\d)\1+$/.test(text);

export function luhn(text: string): boolean {
  const d = digits(text);
  if (d.length < 2) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18,
  FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28,
  IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20,
  LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28,
  NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24,
  SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26,
  UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
}; // biome-ignore format: a table (the SWIFT IBAN registry)

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * A legacy Bitcoin address: 25 bytes in base 58, the last four a digest of the rest. Without this
 * check every id of 26 to 35 letters and digits that starts with 1 or 3 is an address.
 */
export function base58check(text: string): boolean {
  const bytes = new Uint8Array(25);
  for (const ch of text) {
    let carry = BASE58.indexOf(ch);
    if (carry < 0) return false;
    for (let i = 24; i >= 0; i--) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    if (carry !== 0) return false;
  }
  const sum = sha256Bytes(sha256Bytes(bytes.subarray(0, 21)));
  return [0, 1, 2, 3].every((i) => sum[i] === bytes[21 + i]);
}

// BLAKE2b (RFC 7693) on pairs of 32-bit words, low word first: the browser preview runs this too.
const B2B_IV = [
  0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
  0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19,
]; // biome-ignore format: a table

const B2B_SIGMA = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
  11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
  7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
  9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
  2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
  12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
  13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
  6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
  10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
]; // biome-ignore format: a table (the message schedule)

function add64(v: Uint32Array, a: number, b0: number, b1: number) {
  const lo = v[a] + b0;
  v[a + 1] = v[a + 1] + b1 + (lo > 0xffffffff ? 1 : 0);
  v[a] = lo;
}

function mix(
  v: Uint32Array,
  m: Uint32Array,
  a: number,
  b: number,
  c: number,
  d: number,
  x: number,
  y: number,
) {
  add64(v, a, v[b], v[b + 1]);
  add64(v, a, m[x], m[x + 1]);
  let lo = v[d] ^ v[a];
  let hi = v[d + 1] ^ v[a + 1];
  v[d] = hi;
  v[d + 1] = lo;
  add64(v, c, v[d], v[d + 1]);
  lo = v[b] ^ v[c];
  hi = v[b + 1] ^ v[c + 1];
  v[b] = (lo >>> 24) ^ (hi << 8);
  v[b + 1] = (hi >>> 24) ^ (lo << 8);
  add64(v, a, v[b], v[b + 1]);
  add64(v, a, m[y], m[y + 1]);
  lo = v[d] ^ v[a];
  hi = v[d + 1] ^ v[a + 1];
  v[d] = (lo >>> 16) ^ (hi << 16);
  v[d + 1] = (hi >>> 16) ^ (lo << 16);
  add64(v, c, v[d], v[d + 1]);
  lo = v[b] ^ v[c];
  hi = v[b + 1] ^ v[c + 1];
  v[b] = (hi >>> 31) ^ (lo << 1);
  v[b + 1] = (lo >>> 31) ^ (hi << 1);
}

/** Unkeyed BLAKE2b with an `outLength`-byte digest (1 to 64). */
export function blake2b(input: Uint8Array, outLength: number): Uint8Array {
  const h = Uint32Array.from(B2B_IV);
  h[0] ^= 0x01010000 ^ outLength;
  const v = new Uint32Array(32);
  const m = new Uint32Array(32);
  const blocks = Math.max(1, Math.ceil(input.length / 128));
  for (let block = 0; block < blocks; block++) {
    const chunk = new Uint8Array(128);
    chunk.set(input.subarray(block * 128, block * 128 + 128));
    const view = new DataView(chunk.buffer);
    for (let i = 0; i < 32; i++) m[i] = view.getUint32(i * 4, true);
    const counter = Math.min(input.length, (block + 1) * 128);
    v.set(h);
    v.set(B2B_IV, 16);
    v[24] ^= counter;
    v[25] ^= Math.floor(counter / 0x100000000);
    if (block === blocks - 1) {
      v[28] = ~v[28];
      v[29] = ~v[29];
    }
    for (let round = 0; round < 12; round++) {
      const s = (round % 10) * 16;
      const w = (i: number) => B2B_SIGMA[s + i] * 2;
      mix(v, m, 0, 8, 16, 24, w(0), w(1));
      mix(v, m, 2, 10, 18, 26, w(2), w(3));
      mix(v, m, 4, 12, 20, 28, w(4), w(5));
      mix(v, m, 6, 14, 22, 30, w(6), w(7));
      mix(v, m, 0, 10, 20, 30, w(8), w(9));
      mix(v, m, 2, 12, 22, 24, w(10), w(11));
      mix(v, m, 4, 14, 16, 26, w(12), w(13));
      mix(v, m, 6, 8, 18, 28, w(14), w(15));
    }
    for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
  }
  const out = new Uint8Array(outLength);
  for (let i = 0; i < outLength; i++) out[i] = h[i >> 2] >>> (8 * (i & 3));
  return out;
}

const NANO_ALPHABET = "13456789abcdefghijkmnopqrstuwxyz";

/**
 * A Nano (XNO) address: after `nano_` or `xrb_`, 52 base-32 characters hold the 32-byte public key
 * (behind 4 zero bits) and the last 8 a 5-byte BLAKE2b digest of that key, byte-reversed.
 */
export function nanoChecksum(text: string): boolean {
  const body = text.slice(text.indexOf("_") + 1);
  if (body.length !== 60) return false;
  const bytes = new Uint8Array(37); // 32 key bytes + 5 checksum bytes, after the 4 padding bits
  let acc = 0;
  let bits = 0;
  let out = 0;
  for (const ch of body) {
    const value = NANO_ALPHABET.indexOf(ch);
    if (value < 0) return false;
    acc = ((acc << 5) | value) & 0x1fff;
    bits += 5;
    if (out === 0 && bits === 5) {
      if (value > 1) return false; // the 4 padding bits must be zero
      bits = 1;
      continue;
    }
    if (bits >= 8) {
      bits -= 8;
      bytes[out++] = (acc >> bits) & 0xff;
    }
  }
  const key = bytes.subarray(0, 32);
  const digest = blake2b(key, 5).reverse();
  return digest.every((byte, i) => byte === bytes[32 + i]);
}

/** How many letters and digits an IBAN of this country has; undefined for no IBAN country. */
export const ibanLength = (country: string): number | undefined =>
  IBAN_LENGTH[country.toUpperCase()];

export function iban(text: string): boolean {
  const value = text.replace(/[\s-]/g, "").toUpperCase();
  if (IBAN_LENGTH[value.slice(0, 2)] !== value.length) return false;
  const moved = value.slice(4) + value.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const n = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of n) rem = (rem * 10 + Number(c)) % 97;
  }
  return rem === 1;
}

/**
 * Maestro: many prefixes and every length from 12 to 19, so a date of birth with a serial (a
 * Korean resident number) passes too. Its number counts only after a word that says "card".
 */
const MAESTRO = [
  /^(?:50|5[6-8]|6304|6759|676[1-3]|6390)/,
  [12, 13, 14, 15, 16, 17, 18, 19],
] as const;

/** The first digits of a card network. Luhn alone passes one epoch-millisecond number in ten. */
const CARD_NETWORKS: readonly (readonly [prefix: RegExp, lengths: readonly number[]])[] = [
  [/^3[47]/, [15]], // American Express
  [/^3(?:0[0-5]|[68])/, [14]], // Diners Club
  [/^35(?:2[89]|[3-8])/, [16]], // JCB
  [/^4/, [16, 19]], // Visa; its 13-digit numbers are no longer issued
  [/^(?:5[1-5]|2(?:2[2-9]|[3-6]|7[01]|720))/, [16]], // Mastercard
  [/^(?:6011|65|64[4-9])/, [16]], // Discover
  [/^62/, [16, 17, 18, 19]], // UnionPay
  MAESTRO,
];

/**
 * A card number: the Luhn check, and a length that its network issues. The length keeps out what
 * Luhn lets in by chance: an epoch in milliseconds has 13 digits, an IMEI has 15 and starts as a
 * JCB card does.
 */
export function card(text: string): boolean {
  const d = digits(text);
  if (repeated(d) || !luhn(d)) return false;
  return CARD_NETWORKS.some(([prefix, lengths]) => prefix.test(d) && lengths.includes(d.length));
}

/** A card number that only Maestro issues: it needs a word that says "card" (`isCard`). */
export function maestroOnly(text: string): boolean {
  const d = digits(text);
  const fits = ([prefix, lengths]: (typeof CARD_NETWORKS)[number]) =>
    prefix.test(d) && (lengths as readonly number[]).includes(d.length);
  return fits(MAESTRO) && !CARD_NETWORKS.some((network) => network !== MAESTRO && fits(network));
}

export function ipv4(text: string): boolean {
  return text.split(".").every((part) => Number(part) <= 255 && (part === "0" || part[0] !== "0"));
}

export function ipv6(text: string): boolean {
  if (!/^[0-9A-Fa-f:.]+$/.test(text) || (text.match(/::/g) ?? []).length > 1) return false;
  const compressed = text.includes("::");
  const [head, tail] = compressed ? text.split("::") : [text, ""];
  const parts = (side: string | undefined) => (side ? side.split(":") : []);
  const all = [...parts(head), ...parts(tail)];
  if (!all.every((part) => /^[0-9A-Fa-f]{1,4}$/.test(part))) return false;
  return compressed ? all.length <= 7 : all.length === 8;
}

/** Not a number that is printed in adverts and samples. */
export function ssn(text: string): boolean {
  const d = digits(text);
  return !["123456789", "078051120", "219099999"].includes(d) && !repeated(d);
}

export function tckn(text: string): boolean {
  const d = [...text].map(Number);
  const odd = d[0] + d[2] + d[4] + d[6] + d[8];
  const even = d[1] + d[3] + d[5] + d[7];
  return (
    d[0] !== 0 && (((odd * 7 - even) % 10) + 10) % 10 === d[9] && (odd + even + d[9]) % 10 === d[10]
  );
}

export function pesel(text: string): boolean {
  const weights = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
  const sum = weights.reduce((total, weight, i) => total + weight * Number(text[i]), 0);
  return (10 - (sum % 10)) % 10 === Number(text[10]);
}

const CF_ODD: Record<string, number> = {
  0: 1, 1: 0, 2: 5, 3: 7, 4: 9, 5: 13, 6: 15, 7: 17, 8: 19, 9: 21, A: 1, B: 0, C: 5, D: 7, E: 9,
  F: 13, G: 15, H: 17, I: 19, J: 21, K: 2, L: 4, M: 18, N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12,
  T: 14, U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23,
}; // biome-ignore format: a table

export function codiceFiscale(text: string): boolean {
  const value = text.toUpperCase();
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const ch = value[i];
    sum += i % 2 === 0 ? CF_ODD[ch] : ch >= "A" ? ch.charCodeAt(0) - 65 : Number(ch);
  }
  return String.fromCharCode(65 + (sum % 26)) === value[15];
}

const DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

export function dni(text: string): boolean {
  return DNI_LETTERS[Number(text.slice(0, 8)) % 23] === text[8].toUpperCase();
}

export function nie(text: string): boolean {
  return dni("XYZ".indexOf(text[0].toUpperCase()) + text.slice(1));
}

/** A decimal string modulo a small number, without a big integer. */
function mod(decimal: string, by: number): number {
  let rem = 0;
  for (const ch of decimal) rem = (rem * 10 + Number(ch)) % by;
  return rem;
}

export function nir(text: string): boolean {
  const value = text.replace(/[\s.]/g, "").toUpperCase();
  const body = value.slice(0, 13).replace("2A", "19").replace("2B", "18");
  return 97 - mod(body, 97) === Number(value.slice(13));
}

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]; // biome-ignore format: a table
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]; // biome-ignore format: a table

export function verhoeff(text: string): boolean {
  const d = digits(text);
  let c = 0;
  for (let i = 0; i < d.length; i++) {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(d[d.length - 1 - i])]];
  }
  return c === 0;
}

export function cpf(text: string): boolean {
  const d = digits(text);
  if (repeated(d)) return false;
  const check = (n: number) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Number(d[i]) * (n + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return check(9) === Number(d[9]) && check(10) === Number(d[10]);
}

/**
 * Its first 12 places can be capital letters since July 2026 (Instrução Normativa RFB 2.229/2024).
 * A character counts as its ASCII code minus 48: a digit keeps its value and "A" is 17.
 */
export function cnpj(text: string): boolean {
  const d = [...text.replace(/[^0-9A-Z]/g, "")].map((ch) => ch.charCodeAt(0) - 48);
  const check = (n: number) => {
    const weights =
      n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const rem = weights.reduce((total, weight, i) => total + weight * d[i], 0) % 11;
    return rem < 2 ? 0 : 11 - rem;
  };
  return check(12) === d[12] && check(13) === d[13];
}

export function nhs(text: string): boolean {
  const d = digits(text);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * (10 - i);
  const check = 11 - (sum % 11);
  return check !== 10 && (check === 11 ? 0 : check) === Number(d[9]);
}

export function steuerId(text: string): boolean {
  const d = digits(text);
  let product = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (Number(d[i]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  const check = 11 - product;
  return d[0] !== "0" && (check === 10 ? 0 : check) === Number(d[10]);
}

export function bsn(text: string): boolean {
  const d = digits(text).padStart(9, "0");
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(d[i]) * (9 - i);
  return (sum - Number(d[8])) % 11 === 0 && d !== "000000000";
}

/**
 * A Swedish personal number: a date of birth (a samordningsnummer adds 60 to the day), then the
 * Luhn check over the last ten digits.
 */
export function personnummer(text: string): boolean {
  const d = digits(text);
  const month = Number(d.slice(-8, -6));
  const day = Number(d.slice(-6, -4));
  if (month < 1 || month > 12) return false;
  if (!((day >= 1 && day <= 31) || (day >= 61 && day <= 91))) return false;
  return luhn(d.slice(-10));
}

export function hetu(text: string): boolean {
  const n = Number(text.slice(0, 6) + text.slice(7, 10));
  return "0123456789ABCDEFHJKLMNPRSTUVWXY"[n % 31] === text[10].toUpperCase();
}

export function ean13(text: string): boolean {
  const d = digits(text);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}

export function nifPt(text: string): boolean {
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(text[i]) * (9 - i);
  const check = 11 - (sum % 11);
  return (check >= 10 ? 0 : check) === Number(text[8]);
}

export function belgianNn(text: string): boolean {
  const d = digits(text);
  const body = d.slice(0, 9);
  const check = Number(d.slice(9));
  // Born from 2000 on: the body is read with a leading 2.
  return 97 - (Number(body) % 97) === check || 97 - (Number(`2${body}`) % 97) === check;
}

export function rut(text: string): boolean {
  const value = text.replace(/[.\s-]/g, "").toUpperCase();
  const body = value.slice(0, -1);
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const check = 11 - (sum % 11);
  return (check === 11 ? "0" : check === 10 ? "K" : String(check)) === value.slice(-1);
}

export function chinaId(text: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = weights.reduce((total, weight, i) => total + weight * Number(text[i]), 0);
  return "10X98765432"[sum % 11] === text[17].toUpperCase();
}

export function nric(text: string): boolean {
  const value = text.toUpperCase();
  const weights = [2, 7, 6, 5, 4, 3, 2];
  let sum = weights.reduce((total, weight, i) => total + weight * Number(value[i + 1]), 0);
  if (value[0] === "T" || value[0] === "G") sum += 4;
  if (value[0] === "M") sum += 3;
  const table =
    value[0] === "S" || value[0] === "T"
      ? "JZIHGFEDCBA"
      : value[0] === "M"
        ? "XWUTRQPNJLK"
        : "XWUTRQPNMLK";
  return table[sum % 11] === value[8];
}

export function rrn(text: string): boolean {
  const d = digits(text);
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  const sum = weights.reduce((total, weight, i) => total + weight * Number(d[i]), 0);
  return (11 - (sum % 11)) % 10 === Number(d[12]);
}

export function tfn(text: string): boolean {
  const d = digits(text);
  const weights = [1, 4, 3, 7, 5, 8, 6, 9, 10];
  return (
    d.length === 9 &&
    weights.reduce((total, weight, i) => total + weight * Number(d[i]), 0) % 11 === 0
  );
}

export function aba(text: string): boolean {
  const d = [...text].map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0 && text !== "000000000";
}

const VIN_VALUES: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2,
  T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
}; // biome-ignore format: a table

export function vin(text: string): boolean {
  const value = text.toUpperCase();
  if (!/[A-Z]/.test(value) || !/\d/.test(value)) return false;
  const weights = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce(
    (total, weight, i) => total + weight * (VIN_VALUES[value[i]] ?? Number(value[i])),
    0,
  );
  const check = sum % 11;
  return (check === 10 ? "X" : String(check)) === value[8];
}
