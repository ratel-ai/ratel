/**
 * Writes the generated part of the labelled corpus that measures the PII Redaction rules.
 *
 *   pnpm --filter @ratel/platform exec tsx scripts/pii-corpus.mts [--count 1500] [--seed 7]
 *
 * Output: `src/lib/ingest/pii/__fixtures__/corpus/generated.jsonl`, one sample per line, each
 * personal value marked where it stands (`{{EMAIL|ana@example.com}}`; see `evaluate.ts`). The
 * same seed writes the same file, so the file is committed and the test reads it as it is.
 *
 * Every value is made up here. The shapes are those of real agent telemetry: a user message
 * around a JSON block, a tool result that is JSON in a string (sometimes JSON in JSON), camelCase
 * and snake_case field names, six languages, a prompt cut at 1,000 characters. Next to the values
 * stand decoys that only look personal: epoch milliseconds, UUIDs, hex ids, versions, prices,
 * product codes, team mailboxes.
 *
 * A value's format comes from how such a number is written (digits, separators, a prefix), not
 * from the rule that finds it. Only the check digit is taken from `rules/checksums.ts`, by trying
 * digits until the check passes; `rules.test.ts` holds those checks to published samples.
 *
 * `¦` splits each made-up key, so that no scanner reads the file as a leak. The loader drops it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { PiiType } from "@/lib/ingest/pii/catalogue";
import { type LabeledSample, markSample, parseSample } from "@/lib/ingest/pii/evaluate";
import * as check from "@/lib/ingest/pii/rules/checksums";

const { values: args } = parseArgs({
  options: { count: { type: "string", default: "1500" }, seed: { type: "string", default: "7" } },
});
const COUNT = Number(args.count);
const OUT = join(import.meta.dirname, "../src/lib/ingest/pii/__fixtures__/corpus/generated.jsonl");

// ---------- chance ----------
let state = Number(args.seed) >>> 0;
/** mulberry32: the same numbers for the same seed, on every machine. */
function random(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const pick = <T,>(items: readonly T[]): T => items[int(0, items.length - 1)];
const chance = (p: number) => random() < p;
const from = (alphabet: string, n: number) =>
  Array.from({ length: n }, () => alphabet[int(0, alphabet.length - 1)]).join("");
const DIGITS = "0123456789";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const ALNUM = DIGITS + UPPER + LOWER;
const HEX = "0123456789abcdef";
const digits = (n: number) => from(DIGITS, n);
const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** `body` with the first ending out of `endings` that passes `valid`. */
function withCheck(body: string, endings: readonly string[], valid: (text: string) => boolean) {
  for (const ending of endings) if (valid(body + ending)) return body + ending;
  throw new Error(`no valid ending for ${body}`);
}
/** Some bodies have no valid check digit (a remainder of 10): another body is tried. */
function retry(make: () => string): string {
  for (;;) {
    try {
      return make();
    } catch {
      // The next body.
    }
  }
}
const ONE = [...DIGITS];
const TWO = Array.from({ length: 100 }, (_, n) => pad(n, 2));
const date = () => ({ yy: pad(int(50, 99), 2), mm: pad(int(1, 12), 2), dd: pad(int(1, 28), 2) });

// ---------- marks ----------
const mark = (type: PiiType, value: string) => `{{${type}|${value}}}`;
/** A value that rules cannot find: a name or an address in free text. */
const beyond = (type: PiiType, value: string) => `{{${type}~|${value}}}`;
/** A JSON number: the quotes around the mark are taken off after `JSON.stringify`. */
const numeric = (type: PiiType, value: string) => `{{#${type}|${value}}}`;
/** A made-up key, split so that it is no key as it stands in the file. */
const split = (value: string) => `${value.slice(0, 3)}¦${value.slice(3, 9)}¦${value.slice(9)}`;

// ---------- people and places (all made up) ----------
const FIRST = [
  "Ana", "Lucía", "Mateo", "Sofía", "Giulia", "Marco", "Chiara", "João", "Beatriz", "Tiago",
  "Lukas", "Hannah", "Jonas", "Camille", "Hugo", "Léa", "Emma", "Noah", "Olivia", "Liam",
  "Elif", "Mehmet", "Zeynep", "Priya", "Arjun", "Yuki", "Chen", "Amara", "Kofi", "Ingrid",
]; // biome-ignore format: a list
const LAST = [
  "Ríos", "García", "Fernández", "Rossi", "Bianchi", "Ferrari", "Silva", "Santos", "Oliveira",
  "Müller", "Schmidt", "Weber", "Dubois", "Lefèvre", "Moreau", "Smith", "Johnson", "Clark",
  "Yılmaz", "Demir", "Sharma", "Patel", "Tanaka", "Wang", "Okafor", "Mensah", "Lindqvist",
]; // biome-ignore format: a list
const STREETS = [
  "Calle Mayor 12", "Avenida de la Paz 45, 3B", "Via Roma 18", "Corso Italia 7", "Rua das Flores 230",
  "Avenida Paulista 1000", "Hauptstraße 5", "Berliner Allee 21", "12 Rue de la République",
  "8 Avenue Victor Hugo", "221B Baker Street", "742 Evergreen Terrace", "1600 Maple Avenue, Apt 4",
]; // biome-ignore format: a list
const CITIES = [
  "Madrid", "Sevilla", "Milano", "Torino", "Lisboa", "São Paulo", "Berlin", "München", "Lyon",
  "Marseille", "London", "Leeds", "Austin", "Toronto", "İzmir",
]; // biome-ignore format: a list
const DOMAINS = ["example.com", "example.org", "example.net", "mail.example.co.uk", "correo.example.es"];
const ROLES = ["support", "info", "sales", "billing", "no-reply", "hello"];
const ascii = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i")
    .replace(/İ/g, "I")
    .toLowerCase();

const person = () => ({ first: pick(FIRST), last: pick(LAST) });
const fullName = () => {
  const { first, last } = person();
  return `${first} ${last}`;
};

// ---------- values ----------
function email(): string {
  const { first, last } = person();
  const a = ascii(first);
  const b = ascii(last);
  const local = pick([`${a}.${b}`, `${a}_${b}${int(1, 99)}`, `${a[0]}${b}`, `${a}.${b}+shop`, `${a}${int(70, 99)}`]);
  const address = `${local}@${pick(DOMAINS)}`;
  return chance(0.05) ? address.toUpperCase() : address;
}
/** The mailbox of a team: an email like any other. */
const roleMailbox = () => mark("EMAIL", `${pick(ROLES)}@${pick(DOMAINS)}`);

function phoneIntl(): string {
  return pick([
    () => `+1 ${int(201, 989)} ${digits(3)} ${digits(4)}`,
    () => `+1 (${int(201, 989)}) ${digits(3)}-${digits(4)}`,
    () => `+34 6${digits(2)} ${digits(3)} ${digits(3)}`,
    () => `+39 3${digits(2)} ${digits(7)}`,
    () => `+351 9${digits(2)} ${digits(3)} ${digits(3)}`,
    () => `+49 15${digits(1)} ${digits(8)}`,
    () => `+33 6 ${digits(2)} ${digits(2)} ${digits(2)} ${digits(2)}`,
    () => `+44 7${digits(3)} ${digits(6)}`,
    () => `+90 5${digits(2)} ${digits(3)} ${digits(2)} ${digits(2)}`,
    () => `+55 11 9${digits(4)}-${digits(4)}`,
    () => `+34${6}${digits(8)}`,
    () => `+44-20-${digits(4)}-${digits(4)}`,
  ])();
}
const phoneNanp = () =>
  pick([
    () => `(${int(201, 989)}) ${digits(3)}-${digits(4)}`,
    () => `${int(201, 989)}-${digits(3)}-${digits(4)}`,
    () => `${int(201, 989)}.${digits(3)}.${digits(4)}`,
  ])();
/** A national number: found only next to a word for a phone. */
const phoneLocal = () =>
  pick([
    () => `6${digits(2)} ${digits(3)} ${digits(3)}`,
    () => `06 ${digits(2)} ${digits(2)} ${digits(2)} ${digits(2)}`,
    () => `0${int(151, 179)} ${digits(7)}`,
    () => `05${digits(2)} ${digits(3)} ${digits(2)} ${digits(2)}`,
    () => `(0${int(20, 29)}) ${digits(4)} ${digits(4)}`,
    () => `9${digits(8)}`,
  ])();

function card(): string {
  const prefix = pick(["4", "51", "52", "55", "34", "37", "6011"]);
  const length = prefix.startsWith("3") ? 15 : 16;
  const number = withCheck(prefix + digits(length - prefix.length - 1), ONE, check.luhn);
  const groups = length === 15 ? [4, 6, 5] : [4, 4, 4, 4];
  const parts: string[] = [];
  for (let at = 0, i = 0; i < groups.length; at += groups[i++]) parts.push(number.slice(at, at + groups[i]));
  // A dot between groups is rare, and no rule reads it: it is here so that recall is not flattered.
  return parts.join(pick(["", " ", " ", "-", chance(0.04) ? "." : " "]));
}

const mod97 = (text: string) => {
  let rem = 0;
  for (const ch of text) for (const c of ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch) rem = (rem * 10 + Number(c)) % 97;
  return rem;
};
function iban(): string {
  const [country, bban] = pick<[string, () => string]>([
    ["DE", () => digits(18)],
    ["ES", () => digits(20)],
    ["IT", () => from(UPPER, 1) + digits(22)],
    ["FR", () => digits(23)],
    ["PT", () => digits(21)],
    ["GB", () => from(UPPER, 4) + digits(14)],
    ["NL", () => from(UPPER, 4) + digits(10)],
    ["TR", () => digits(22)],
  ]);
  const body = bban();
  const value = country + pad(98 - mod97(`${body}${country}00`), 2) + body;
  if (chance(0.5)) return value;
  const grouped = value.match(/.{1,4}/g)?.join(" ") ?? value;
  return chance(0.04) ? grouped.toLowerCase() : grouped;
}

const ipv4 = () => `${pick([8, 23, 45, 62, 81, 93, 104, 151, 185, 203])}.${int(0, 255)}.${int(0, 255)}.${int(1, 254)}`;
const ipv6 = () =>
  chance(0.5)
    ? `2001:db8:${from(HEX, 4)}::${from(HEX, 3)}:${from(HEX, 4)}`
    : Array.from({ length: 8 }, () => from(HEX, 4)).join(":");
const mac = () => Array.from({ length: 6 }, () => from("0123456789ABCDEF", 2)).join(pick([":", "-"]));
const coordinates = () => `${int(-60, 60)}.${digits(6)}, ${int(-170, 170)}.${digits(6)}`;
const birthDate = () => {
  const { mm, dd } = date();
  const yyyy = int(1950, 2004);
  return pick([`${yyyy}-${mm}-${dd}`, `${dd}.${mm}.${yyyy}`, `${dd}/${mm}/${yyyy}`, `${mm}/${dd}/${String(yyyy).slice(2)}`]);
};
const postalCode = () => pick([() => digits(5), () => `${digits(4)}-${digits(3)}`, () => `${from(UPPER, 2)}${digits(1)} ${digits(1)}${from(UPPER, 2)}`])();

/** A national number, with the words that say what it is when the number alone does not. */
interface NationalId {
  type: PiiType;
  value: () => string;
  /** Words that go before the value. Empty: the value stands on its own. */
  words: readonly string[];
}
const IDS: readonly NationalId[] = [
  { type: "US_SSN", value: () => `${pad(int(1, 665), 3)}-${pad(int(1, 99), 2)}-${pad(int(1, 9999), 4)}`, words: [] },
  { type: "US_SSN", value: () => `9${digits(2)}-7${digits(1)}-${digits(4)}`, words: [] },
  {
    type: "UK_NINO",
    value: () => {
      const text = `${pick(["AB", "CE", "JH", "PR", "SW"])}${digits(6)}${pick([..."ABCD"])}`;
      return chance(0.5) ? text : `${text.slice(0, 2)} ${text.slice(2, 4)} ${text.slice(4, 6)} ${text.slice(6, 8)} ${text[8]}`;
    },
    words: [],
  },
  {
    type: "UK_NHS",
    value: () => {
      const text = withCheck(digits(9), ONE, check.nhs);
      return chance(0.5) ? text : `${text.slice(0, 3)} ${text.slice(3, 6)} ${text.slice(6)}`;
    },
    words: ["NHS number", "NHS no."],
  },
  { type: "DE_TAX_ID", value: () => withCheck(int(1, 9) + digits(9), ONE, check.steuerId), words: ["Steuer-ID", "IdNr", "Steueridentifikationsnummer"] },
  {
    type: "IT_FISCAL_CODE",
    value: () => withCheck(`${from(UPPER, 6)}${digits(2)}${pick([..."ABCDEHLMPRST"])}${pad(int(1, 28), 2)}${from(UPPER, 1)}${digits(3)}`, [...UPPER], check.codiceFiscale),
    words: [],
  },
  { type: "ES_DNI", value: () => withCheck(digits(8), [..."TRWAGMYFPDXBNJZSQVHLCKE"], check.dni), words: [] },
  { type: "ES_DNI", value: () => withCheck(pick([..."XYZ"]) + digits(7), [..."TRWAGMYFPDXBNJZSQVHLCKE"], check.nie), words: [] },
  {
    type: "FR_NIR",
    value: () => {
      const { yy, mm } = date();
      const text = withCheck(`${int(1, 2)}${yy}${mm}${pad(int(1, 95), 2)}${digits(3)}${digits(3)}`, TWO, check.nir);
      return chance(0.5) ? text : `${text[0]} ${text.slice(1, 3)} ${text.slice(3, 5)} ${text.slice(5, 7)} ${text.slice(7, 10)} ${text.slice(10, 13)} ${text.slice(13)}`;
    },
    words: [],
  },
  { type: "NL_BSN", value: () => withCheck(int(1, 9) + digits(7), ONE, check.bsn), words: ["BSN", "burgerservicenummer"] },
  {
    type: "BE_NATIONAL_NUMBER",
    value: () => {
      const { yy, mm, dd } = date();
      const text = withCheck(`${yy}${mm}${dd}${digits(3)}`, TWO, check.belgianNn);
      return chance(0.5) ? text : `${yy}.${mm}.${dd}-${text.slice(6, 9)}.${text.slice(9)}`;
    },
    words: ["rijksregisternummer", "registre national", "national number"],
  },
  {
    type: "PL_PESEL",
    value: () => {
      const { yy, mm, dd } = date();
      return withCheck(`${yy}${mm}${dd}${digits(4)}`, ONE, check.pesel);
    },
    words: ["PESEL"],
  },
  {
    type: "SE_PERSONNUMMER",
    value: () => {
      const { yy, mm, dd } = date();
      const text = withCheck(`${yy}${mm}${dd}${digits(3)}`, ONE, check.luhn);
      return `${chance(0.3) ? "19" : ""}${text.slice(0, 6)}-${text.slice(6)}`;
    },
    words: [],
  },
  {
    type: "FI_HETU",
    value: () => {
      const { yy, mm, dd } = date();
      return withCheck(`${dd}${mm}${yy}-${digits(3)}`, [..."0123456789ABCDEFHJKLMNPRSTUVWXY"], check.hetu);
    },
    words: [],
  },
  {
    type: "CH_AHV",
    value: () => {
      const text = withCheck(`756${digits(9)}`, ONE, check.ean13);
      return chance(0.7) ? `${text.slice(0, 3)}.${text.slice(3, 7)}.${text.slice(7, 11)}.${text.slice(11)}` : text;
    },
    words: [],
  },
  { type: "PT_NIF", value: () => withCheck(pick([..."1235689"]) + digits(7), ONE, check.nifPt), words: ["NIF", "contribuinte"] },
  { type: "TR_TCKN", value: () => withCheck(int(1, 9) + digits(8), TWO, check.tckn), words: ["TC kimlik no", "T.C.", "TCKN"] },
  {
    type: "IN_AADHAAR",
    value: () => {
      const text = withCheck(int(2, 9) + digits(10), ONE, check.verhoeff);
      return chance(0.6) ? `${text.slice(0, 4)} ${text.slice(4, 8)} ${text.slice(8)}` : text;
    },
    words: ["Aadhaar", "UIDAI"],
  },
  { type: "IN_PAN", value: () => `${from(UPPER, 3)}${pick([..."ABCFGHJLPT"])}${from(UPPER, 1)}${digits(4)}${from(UPPER, 1)}`, words: ["PAN", "PAN card"] },
  {
    type: "BR_CPF",
    value: () => {
      const text = withCheck(digits(9), TWO, check.cpf);
      return `${text.slice(0, 3)}.${text.slice(3, 6)}.${text.slice(6, 9)}-${text.slice(9)}`;
    },
    words: [],
  },
  {
    type: "BR_CPF",
    value: () => {
      const text = withCheck(`${digits(8)}0001`, TWO, check.cnpj);
      return `${text.slice(0, 2)}.${text.slice(2, 5)}.${text.slice(5, 8)}/${text.slice(8, 12)}-${text.slice(12)}`;
    },
    words: [],
  },
  {
    type: "CA_SIN",
    value: () => {
      const text = withCheck(int(1, 7) + digits(7), ONE, check.luhn);
      return `${text.slice(0, 3)} ${text.slice(3, 6)} ${text.slice(6)}`;
    },
    words: ["SIN number", "social insurance number"],
  },
  {
    type: "AU_TFN",
    value: () => {
      const text = withCheck(digits(7), TWO, check.tfn);
      return `${text.slice(0, 3)} ${text.slice(3, 6)} ${text.slice(6)}`;
    },
    words: ["TFN", "tax file number"],
  },
  { type: "SG_NRIC", value: () => withCheck(pick(["S", "T"]) + digits(7), [...UPPER], check.nric), words: [] },
  {
    type: "KR_RRN",
    value: () => {
      const { yy, mm, dd } = date();
      const text = withCheck(`${yy}${mm}${dd}${int(1, 4)}${digits(5)}`, ONE, check.rrn);
      return `${text.slice(0, 6)}-${text.slice(6)}`;
    },
    words: [],
  },
  {
    type: "CN_RESIDENT_ID",
    value: () => {
      const { mm, dd } = date();
      return withCheck(`${pick(["110105", "310104", "440305"])}19${pad(int(50, 99), 2)}${mm}${dd}${digits(3)}`, [...DIGITS, "X"], check.chinaId);
    },
    words: [],
  },
  {
    type: "ZA_ID",
    value: () => {
      const { yy, mm, dd } = date();
      return withCheck(`${yy}${mm}${dd}${digits(4)}${int(0, 1)}8`, ONE, check.luhn);
    },
    words: ["ID number", "RSA ID"],
  },
  {
    type: "CL_RUT",
    value: () => {
      const text = withCheck(int(5, 25) + digits(6), [...DIGITS, "K"], check.rut);
      const body = text.slice(0, -1);
      return `${body.slice(0, -6)}.${body.slice(-6, -3)}.${body.slice(-3)}-${text.slice(-1)}`;
    },
    words: [],
  },
  {
    type: "MX_CURP",
    value: () => {
      const { yy, mm, dd } = date();
      return `${from(UPPER, 1)}${pick([..."AEIOU"])}${from(UPPER, 2)}${yy}${mm}${dd}${pick(["H", "M"])}${from(UPPER, 2)}${from("BCDFGHJKLMNPQRSTVWXYZ", 3)}${digits(2)}`;
    },
    words: [],
  },
  { type: "PASSPORT", value: () => from(UPPER, 1) + digits(8), words: ["passport", "passport no.", "Reisepass", "pasaporte", "passeport", "passaporto"] },
  { type: "DRIVER_LICENSE", value: () => from(UPPER, 1) + digits(7), words: ["driver license", "driving licence", "Führerschein", "permis de conduire"] },
  { type: "IMEI", value: () => withCheck(`35${digits(12)}`, ONE, check.luhn), words: ["IMEI"] },
  {
    type: "VIN",
    value: () => {
      const alphabet = "ABCDEFGHJKLMNPRSTUVWXYZ0123456789";
      for (;;) {
        const body = `1HG${from(alphabet, 5)}`;
        const tail = from(alphabet, 2) + digits(6);
        for (const c of [...DIGITS, "X"]) if (check.vin(body + c + tail)) return body + c + tail;
      }
    },
    words: ["VIN", "vehicle"],
  },
  { type: "CRYPTO_ADDRESS", value: () => `0x${from("0123456789abcdefABCDEF", 40)}`, words: [] },
  { type: "CRYPTO_ADDRESS", value: () => `bc1q${from("acdefghjklmnpqrstuvwxyz023456789", 38)}`, words: [] },
];

/** A national number in a sentence. One in seven stands without its words: Default does not find it. */
function nationalId(): string {
  const id = pick(IDS);
  const value = mark(id.type, retry(id.value));
  if (id.words.length === 0 || chance(0.14)) return value;
  return `${pick(id.words)}${pick([" ", ": ", " is ", " "])}${value}`;
}

const apiKey = () =>
  split(
    pick([
      () => `AKIA${from("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)}`,
      () => `AIza${from(ALNUM, 35)}`,
      () => `sk_live_${from(ALNUM, 24)}`,
      () => `rk_test_${from(ALNUM, 24)}`,
      () => `whsec_${from(ALNUM, 32)}`,
      () => `sk-proj-${from(ALNUM, 48)}`,
      () => `sk-ant-api03-${from(ALNUM, 93)}`,
      () => `ghp_${from(ALNUM, 36)}`,
      () => `glpat-${from(ALNUM, 20)}`,
      () => `xoxb-${digits(12)}-${digits(13)}-${from(ALNUM, 24)}`,
      () => `SG.${from(ALNUM, 22)}.${from(ALNUM, 43)}`,
      () => `npm_${from(ALNUM, 36)}`,
      () => `hf_${from(ALNUM, 34)}`,
      () => `gsk_${from(ALNUM, 52)}`,
      () => `rtl_${from(ALNUM, 32)}`,
      () => `SK${from(HEX, 32)}`,
    ])(),
  );
const B64URL = `${ALNUM}-_`;
const jwt = () => split(`eyJ${from(B64URL, 33)}.eyJ${from(B64URL, int(40, 120))}.${from(B64URL, 43)}`);
const password = () => `${from(UPPER, 1)}${from(LOWER, int(4, 7))}${digits(int(2, 4))}${pick(["!", "#", "$", "%", ""])}`;
const privateKey = () =>
  `-----BEGIN ¦RSA PRIVATE¦ KEY-----\\n${from(ALNUM, 64)}\\n${from(ALNUM, 64)}\\n-----END ¦RSA PRIVATE¦ KEY-----`;

// ---------- decoys: text that only looks personal ----------
const uuid = () => `${from(HEX, 8)}-${from(HEX, 4)}-4${from(HEX, 3)}-a${from(HEX, 3)}-${from(HEX, 12)}`;
const epochMs = () => `17${digits(11)}`;
const isoTime = () => `2026-${pad(int(1, 12), 2)}-${pad(int(1, 28), 2)}T${pad(int(0, 23), 2)}:${pad(int(0, 59), 2)}:${pad(int(0, 59), 2)}.${digits(3)}Z`;
const version = () => `${int(0, 12)}.${int(0, 40)}.${int(0, 99)}`;
const price = () => `${int(1, 4999)}.${digits(2)}`;
const orderNo = () => pick([() => `ORD-${digits(8)}`, () => digits(9), () => `#${digits(6)}`, () => digits(11)])();
const sku = () => pick([() => `${from(UPPER, 2)}${digits(2)} ${digits(4)} ${digits(4)}`, () => `SKU-${from(UPPER, 3)}-${digits(5)}`, () => digits(13)])();
const hexId = () => from(HEX, pick([16, 24, 32, 40]));
const decoy = () =>
  pick([
    () => `order ${orderNo()}`,
    () => `ref ${uuid()}`,
    () => `at ${isoTime()}`,
    () => `ts ${epochMs()}`,
    () => `v${version()}`,
    () => `total ${price()} EUR`,
    () => `sku ${sku()}`,
    () => `trace ${hexId()}`,
    () => `qty ${int(1, 250)}`,
    () => `invoice ${int(2020, 2026)}${digits(7)}`,
  ])();

// ---------- sentences ----------
type Slot = () => string;
const SLOTS: Record<string, Slot> = {
  EMAIL: () => mark("EMAIL", email()),
  PHONE: () => mark("PHONE", chance(0.75) ? phoneIntl() : phoneNanp()),
  NAME: () => beyond("PERSON_NAME", fullName()),
  STREET: () => beyond("ADDRESS", pick(STREETS)),
  CITY: () => beyond("CITY", pick(CITIES)),
  CARD: () => mark("CREDIT_CARD", card()),
  IBAN: () => mark("IBAN", iban()),
  ID: nationalId,
  DECOY: decoy,
  ROLE: roleMailbox,
};

/** `<EMAIL>` and the like in a sentence, filled. */
const fill = (template: string) => template.replace(/<([A-Z]+)>/g, (_, slot: string) => SLOTS[slot]());

const SENTENCES: Record<string, { plain: string[]; phone: string; birth: string; cvv: string; account: string }> = {
  en: {
    plain: [
      "Hi, this is <NAME>. Please send the invoice to <EMAIL>.",
      "You can reach me on <PHONE> after 5pm, <DECOY>.",
      "My card <CARD> was charged twice, see <DECOY>.",
      "Refund to <IBAN> please. Thanks, <NAME>",
      "I moved to <STREET>, <CITY>. Update my details.",
      "For verification: <ID>.",
      "Contact <ROLE> if the export fails (<DECOY>, <DECOY>).",
      "Customer <NAME> (<EMAIL>, <PHONE>) asked about <DECOY>.",
      "The job finished, <DECOY>, <DECOY>. Nothing else to report.",
    ],
    phone: "phone",
    birth: "date of birth",
    cvv: "CVV",
    account: "account number",
  },
  es: {
    plain: [
      "Hola, soy <NAME>. Envíen la factura a <EMAIL>, por favor.",
      "Pueden llamarme al <PHONE> por la tarde, <DECOY>.",
      "Mi tarjeta <CARD> fue cobrada dos veces, <DECOY>.",
      "Hagan el reembolso a <IBAN>. Gracias, <NAME>",
      "Me mudé a <STREET>, <CITY>. Actualicen mis datos.",
      "Para la verificación: <ID>.",
      "Escriban a <ROLE> si falla la exportación (<DECOY>).",
      "El cliente <NAME> (<EMAIL>) preguntó por el <DECOY>.",
      "Sin novedades: <DECOY>, <DECOY>.",
    ],
    phone: "teléfono",
    birth: "fecha de nacimiento",
    cvv: "CVV",
    account: "número de cuenta",
  },
  it: {
    plain: [
      "Buongiorno, sono <NAME>. Inviate la fattura a <EMAIL>.",
      "Potete chiamarmi al <PHONE> dopo le 17, <DECOY>.",
      "La mia carta <CARD> è stata addebitata due volte, <DECOY>.",
      "Rimborso su <IBAN>, grazie. <NAME>",
      "Mi sono trasferito in <STREET>, <CITY>.",
      "Per la verifica: <ID>.",
      "Scrivete a <ROLE> se l'esportazione fallisce (<DECOY>).",
      "Il cliente <NAME> (<EMAIL>) ha chiesto del <DECOY>.",
      "Nessuna novità: <DECOY>, <DECOY>.",
    ],
    phone: "telefono",
    birth: "data di nascita",
    cvv: "CVV",
    account: "numero di conto",
  },
  pt: {
    plain: [
      "Olá, aqui é <NAME>. Enviem a fatura para <EMAIL>.",
      "Podem ligar para <PHONE> depois das 17h, <DECOY>.",
      "O meu cartão <CARD> foi cobrado duas vezes, <DECOY>.",
      "Reembolso para <IBAN>, obrigado. <NAME>",
      "Mudei-me para <STREET>, <CITY>.",
      "Para verificação: <ID>.",
      "Escrevam para <ROLE> se a exportação falhar (<DECOY>).",
      "O cliente <NAME> (<EMAIL>) perguntou sobre o <DECOY>.",
      "Sem novidades: <DECOY>, <DECOY>.",
    ],
    phone: "telefone",
    birth: "data de nascimento",
    cvv: "CVV",
    account: "account number",
  },
  de: {
    plain: [
      "Guten Tag, hier ist <NAME>. Bitte senden Sie die Rechnung an <EMAIL>.",
      "Sie erreichen mich unter <PHONE> nach 17 Uhr, <DECOY>.",
      "Meine Karte <CARD> wurde doppelt belastet, <DECOY>.",
      "Erstattung bitte auf <IBAN>. Danke, <NAME>",
      "Ich bin nach <STREET>, <CITY> umgezogen.",
      "Zur Verifizierung: <ID>.",
      "Schreiben Sie an <ROLE>, wenn der Export fehlschlägt (<DECOY>).",
      "Der Kunde <NAME> (<EMAIL>) fragte nach <DECOY>.",
      "Keine Neuigkeiten: <DECOY>, <DECOY>.",
    ],
    phone: "Telefon",
    birth: "Geburtsdatum",
    cvv: "CVC",
    account: "Kontonummer",
  },
  fr: {
    plain: [
      "Bonjour, c'est <NAME>. Merci d'envoyer la facture à <EMAIL>.",
      "Vous pouvez me joindre au <PHONE> après 17h, <DECOY>.",
      "Ma carte <CARD> a été débitée deux fois, <DECOY>.",
      "Remboursement sur <IBAN>, merci. <NAME>",
      "J'ai déménagé au <STREET>, <CITY>.",
      "Pour la vérification : <ID>.",
      "Écrivez à <ROLE> si l'export échoue (<DECOY>).",
      "Le client <NAME> (<EMAIL>) a demandé le <DECOY>.",
      "Rien à signaler : <DECOY>, <DECOY>.",
    ],
    phone: "téléphone",
    birth: "date de naissance",
    cvv: "CVV",
    account: "account number",
  },
};
const LANGS = Object.keys(SENTENCES);

/** Sentences of one language, with values that need a word of that language next to them. */
function sentences(lang: string, count: number): string {
  const words = SENTENCES[lang];
  const out: string[] = [];
  const unused = [...words.plain];
  for (let i = 0; i < count; i++) {
    const kind = random();
    // No sentence twice in one message.
    if (kind < 0.7) out.push(fill(unused.splice(int(0, unused.length - 1), 1)[0]));
    else if (kind < 0.78) out.push(`${words.phone}: ${mark("PHONE", phoneLocal())}`);
    else if (kind < 0.85) out.push(`${words.birth}: ${mark("DATE_OF_BIRTH", birthDate())}`);
    else if (kind < 0.9) out.push(`${fill("<CARD>")}, exp ${mark("CARD_EXPIRY", `${pad(int(1, 12), 2)}/${int(27, 31)}`)}, ${words.cvv} ${mark("CARD_CVV", digits(3))}`);
    else if (kind < 0.94) out.push(`${words.account} ${mark("BANK_ACCOUNT", digits(int(8, 12)))}`);
    else if (kind < 0.97) out.push(`IP ${mark("IP_ADDRESS", chance(0.8) ? ipv4() : ipv6())}, device ${mark("MAC_ADDRESS", mac())}`);
    else out.push(`${pick(["location", "GPS", "coordinates:"])} ${mark("GEO_COORDINATES", coordinates())}`);
  }
  return out.join(pick([" ", "\n", " "]));
}

// ---------- JSON records ----------
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
/** A field name in the style of its record: `first_name` or `firstName`. */
const named = (camel: boolean, name: string) =>
  camel ? name.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase()) : name;

function customer(camel: boolean): { [key: string]: Json } {
  const k = (name: string) => named(camel, name);
  const { first, last } = person();
  const record: { [key: string]: Json } = { id: chance(0.5) ? uuid() : int(1000, 999999) };
  if (chance(0.6)) {
    record[k("first_name")] = mark("PERSON_NAME", first);
    record[k("last_name")] = mark("PERSON_NAME", last);
  } else {
    record[k(pick(["full_name", "customer_name", "display_name"]))] = mark("PERSON_NAME", `${first} ${last}`);
  }
  record[k(pick(["email", "email_address", "contact_email"]))] = mark("EMAIL", email());
  if (chance(0.7)) {
    record[k(pick(["phone", "phone_number", "mobile"]))] = chance(0.15)
      ? numeric("PHONE", `34${6}${digits(8)}`)
      : mark("PHONE", chance(0.6) ? phoneIntl() : phoneLocal());
  }
  if (chance(0.45)) {
    record[k(pick(["address", "street_address", "billing_address"]))] = mark("ADDRESS", pick(STREETS));
    record.city = mark("CITY", pick(CITIES));
    record[k(pick(["postal_code", "zip", "zip_code"]))] = mark("POSTAL_CODE", postalCode());
  }
  if (chance(0.2)) record[k(pick(["date_of_birth", "dob", "birth_date"]))] = mark("DATE_OF_BIRTH", birthDate());
  if (chance(0.3)) record[k("created_at")] = isoTime();
  if (chance(0.3)) record[k("last_order_id")] = orderNo();
  if (chance(0.2)) record[k("updated_ms")] = Number(epochMs());
  if (chance(0.15)) record.notes = fill(pick(["Called <NAME> about <DECOY>", "VIP, <DECOY>", "prefers email"]));
  return record;
}

const product = (camel: boolean): { [key: string]: Json } => ({
  // `name` here is a product: it must stay.
  name: pick(["Trail Shoes", "Espresso Beans 1kg", "USB-C Cable", "Wool Scarf", "Desk Lamp"]),
  sku: sku(),
  price: Number(price()),
  [named(camel, "updated_at")]: isoTime(),
  [named(camel, "stock_count")]: int(0, 400),
});

function toolResult(camel: boolean): Json {
  const k = (name: string) => named(camel, name);
  const kind = random();
  if (kind < 0.3) return customer(camel);
  if (kind < 0.45) return { results: Array.from({ length: int(2, 4) }, () => customer(camel)), total: int(2, 80), [k("next_cursor")]: hexId() };
  if (kind < 0.57) {
    return {
      [k("order_id")]: orderNo(),
      status: pick(["shipped", "pending", "refunded"]),
      total: Number(price()),
      items: Array.from({ length: int(1, 3) }, () => product(camel)),
      customer: customer(camel),
    };
  }
  if (kind < 0.69) {
    return {
      // A JWT is found by its shape before its field name: the label is the token's.
      [k("access_token")]: mark("AUTH_TOKEN", jwt()),
      [k("refresh_token")]: mark("SECRET", split(from(ALNUM, 40))),
      [k("expires_in")]: 3600,
      [k("token_type")]: "Bearer",
      user: { id: uuid(), email: mark("EMAIL", email()) },
    };
  }
  if (kind < 0.78) {
    return {
      [k("payment_id")]: `pay_${from(ALNUM, 14)}`,
      [k("card_number")]: mark("CREDIT_CARD", card()),
      cvv: mark("CARD_CVV", digits(3)),
      iban: mark("IBAN", iban()),
      amount: Number(price()),
      [k("created_ms")]: Number(epochMs()),
    };
  }
  if (kind < 0.86) {
    return {
      ok: false,
      error: { code: pick(["NOT_FOUND", "RATE_LIMITED", "NO_SUCH_TOOL"]), message: `Request ${uuid()} failed at ${isoTime()}` },
      [k("request_ip")]: mark("IP_ADDRESS", ipv4()),
    };
  }
  if (kind < 0.93) return { products: Array.from({ length: int(2, 5) }, () => product(camel)), version: version() };
  return {
    config: {
      [k("api_key")]: mark("API_KEY", apiKey()),
      ...(chance(0.3) ? { [k("private_key")]: mark("PRIVATE_KEY", privateKey()) } : {}),
      [k("database_url")]: `postgres://app:${mark("SECRET", from(ALNUM, int(10, 18)))}@db.internal:5432/shop`,
      region: "eu-west-1",
    },
    [k("deployed_at")]: isoTime(),
  };
}

/** `JSON.stringify`, with the marked numbers as numbers. */
function json(value: Json, pretty = chance(0.3)): string {
  return JSON.stringify(value, null, pretty ? 2 : 0).replace(/"\{\{#([A-Z_]+)\|([^{}]*)\}\}"/g, "{{$1|$2}}");
}

// ---------- shapes ----------
interface Draft {
  shape: string;
  lang: string;
  text: string;
}

const SHAPES: readonly (readonly [weight: number, make: () => Draft])[] = [
  [20, () => {
    const lang = pick(LANGS);
    return { shape: "user_message", lang, text: sentences(lang, int(1, 4)) };
  }],
  [10, () => {
    const lang = pick(LANGS);
    return {
      shape: "user_message_with_json",
      lang,
      text: `${sentences(lang, 1)}\n\n${pick(["Context:", "<context>", "Data:"])}\n${json(customer(chance(0.5)))}\n\n${sentences(lang, 1)}`,
    };
  }],
  [22, () => ({ shape: "tool_result_json", lang: "en", text: json(toolResult(chance(0.5))) })],
  [10, () => ({
    shape: "tool_result_json_in_json",
    lang: "en",
    text: json({ content: [{ type: "text", text: json(toolResult(chance(0.5)), false) }], isError: false }, false),
  })],
  [8, () => {
    const lang = pick(LANGS);
    return {
      shape: "tool_arguments",
      lang,
      text: json(
        pick<() => Json>([
          () => ({ to: mark("EMAIL", email()), subject: `Re: ${decoy()}`, body: sentences(lang, 2) }),
          () => ({ phone: mark("PHONE", phoneIntl()), message: sentences(lang, 1) }),
          () => ({ query: fill("orders for <NAME>"), limit: 20, [chance(0.5) ? "customerId" : "customer_id"]: uuid() }),
          () => ({ email: mark("EMAIL", email()), password: mark("SECRET", password()) }),
        ])(),
      ),
    };
  }],
  [7, () => {
    const lang = pick(LANGS);
    return {
      shape: "system_prompt",
      lang,
      text: [
        "You are the assistant of an online shop. Answer briefly and never invent an order.",
        `Runtime ${version()}, build ${hexId()}, deployed ${isoTime()}. Escalate to ${roleMailbox()}.`,
        chance(0.3) ? `Authorization: Bearer ${mark("AUTH_TOKEN", jwt())}` : `Limit: ${int(1000, 8000)} tokens per answer.`,
        chance(0.25) ? `STRIPE_KEY=${mark("API_KEY", apiKey())}` : `Catalog size ${int(100, 9000)}, ${decoy()}.`,
        sentences(lang, 1),
      ].join("\n"),
    };
  }],
  [6, () => {
    const lang = pick(LANGS);
    return {
      shape: "memory_records",
      lang,
      text: json(
        Array.from({ length: int(2, 4) }, () =>
          fill(pick(["The user is <NAME>.", "Email: <EMAIL>", "Prefers calls at <PHONE>", "Lives in <CITY>", "Last order: <DECOY>", "ID on file: <ID>"])),
        ),
      ),
    };
  }],
  [5, () => ({
    shape: "messages",
    lang: "en",
    text: json([
      { role: "user", parts: [{ type: "text", content: sentences("en", 1) }] },
      { role: "assistant", parts: [{ type: "tool_call", id: `call_${from(ALNUM, 12)}`, name: "find_customer", arguments: { email: mark("EMAIL", email()) } }] },
      {
        role: "tool",
        parts: [{
          type: "tool_call_response",
          id: `call_${from(ALNUM, 12)}`,
          // `name` next to an email, in a tool result: a person.
          response: { name: mark("PERSON_NAME", fullName()), email: mark("EMAIL", email()), tier: "gold", since: isoTime() },
        }],
      },
    ]),
  })],
  [5, () => ({ shape: "prompt_cut", lang: "en", text: json({ results: Array.from({ length: 8 }, () => customer(chance(0.5))) }, false) })],
  [7, () => ({
    shape: "benign",
    lang: "en",
    text: pick<() => string>([
      () => Array.from({ length: int(3, 7) }, decoy).join("; "),
      () => json({ products: Array.from({ length: 3 }, () => product(chance(0.5))), requestId: uuid(), tookMs: int(3, 900) }),
      () => json({ type: "object", properties: { email: { type: "string", description: "The customer's email" }, password: { type: "string" } }, required: ["email"] }),
      () => `span ${hexId().slice(0, 16)} trace ${from(HEX, 32)} start ${epochMs()}000000 tokens in ${int(100, 90000)} out ${int(10, 4000)} cost 0.00${digits(4)}`,
      () => `GET /v${int(1, 3)}/orders/${orderNo()} 200 in ${int(3, 900)}ms, node v${version()}, max_tokens: ${int(256, 8192)}, token_count=${int(100, 128000)}`,
    ])(),
  })],
];
const TOTAL_WEIGHT = SHAPES.reduce((sum, [weight]) => sum + weight, 0);

function draft(): Draft {
  let roll = random() * TOTAL_WEIGHT;
  for (const [weight, make] of SHAPES) {
    roll -= weight;
    if (roll < 0) return make();
  }
  return SHAPES[0][1]();
}

/** A prompt as stored in a summary: its first 1,000 characters, never cut inside a value. */
function cut(sample: LabeledSample, limit = 1000): LabeledSample {
  let end = Math.min(limit, sample.text.length);
  for (const span of sample.spans) if (span.start < end && end < span.end) end = span.start;
  return { ...sample, text: sample.text.slice(0, end), spans: sample.spans.filter((span) => span.end <= end) };
}

// ---------- every kind of number, enough times ----------
/**
 * The shapes above pick a national number by chance, and forty kinds share few places: a score
 * for a type would be a number about three values. Each kind gets its own samples, in the three
 * ways a number arrives: in a sentence after its words, as a field of a record, and alone.
 */
const PER_KIND = 30;
const fieldOf = (words: readonly string[], camel: boolean) =>
  named(camel, pick(words).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));

function coverage(id: NationalId): Draft {
  const lang = pick(LANGS);
  const value = mark(id.type, retry(id.value));
  const way = random();
  if (way < 0.25) {
    const camel = chance(0.5);
    const key = id.words.length > 0 ? fieldOf(id.words, camel) : named(camel, pick(["document_number", "id_number", "reference"]));
    return { shape: "tool_result_json", lang: "en", text: json({ ...customer(camel), [key]: value }) };
  }
  // On a line of its own: two numbers side by side are one number to every reader.
  const lead = `${sentences(lang, 1)}${pick(["\n", "\n\n", " | "])}`;
  if (id.words.length === 0 || way < 0.4) return { shape: "user_message", lang, text: `${lead}${value}` };
  return { shape: "user_message", lang, text: `${lead}${pick(id.words)}${pick([" ", ": ", " is ", " "])}${value}` };
}

const lines: string[] = [];
let kindAt = 0;
for (const id of IDS) {
  for (let i = 0; i < PER_KIND; i++) {
    lines.push(JSON.stringify({ id: `kind-${pad(kindAt++, 4)}`, ...coverage(id) }));
  }
}
for (let i = 0; i < COUNT; i++) {
  const made = draft();
  const id = `gen-${pad(i, 4)}`;
  if (made.shape === "prompt_cut") {
    // The joints are put back after the cut: a cut key is still no key in the file.
    const whole = parseSample({ id, ...made });
    lines.push(JSON.stringify(markSample(cut(whole))).replace(/(\{\{(?:API_KEY|AUTH_TOKEN|SECRET)\|.{3})/g, "$1¦"));
  } else {
    lines.push(JSON.stringify({ id, shape: made.shape, lang: made.lang, text: made.text }));
  }
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${lines.join("\n")}\n`);
process.stdout.write(`${lines.length} samples, ${Math.round(lines.join("\n").length / 1024)} KB: ${OUT}\n`);
