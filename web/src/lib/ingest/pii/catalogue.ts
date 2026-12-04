/**
 * What PII Redaction can identify: one entry per type a project switches on or off. Safe for the
 * browser: the settings page lists these, and ingest reads the same list.
 *
 * `since` is the tier of a type: `relaxed` for what nobody needs to read to debug an agent
 * (secrets, payment data, government IDs), `strict` for who a person is and where. The page has
 * one template with every type; stored rows of earlier drafts name a tier. `found` says how
 * phase 1 finds it: by a `pattern` anywhere in text, or only as the value of a named `field`
 * (`{"first_name": "…"}`), or as a field and after a phrase that introduces it (`intro`: "my name
 * is …"); a model can find them in free text later, under the same id.
 */

/** The tiers of a type, loosest first. */
export const PII_TIERS = ["relaxed", "strict"] as const;
export type PiiTier = (typeof PII_TIERS)[number];

/** The one template: every type on, and the project switches types off and on. */
export const PII_PRESETS = ["standard"] as const;
export type PiiPreset = (typeof PII_PRESETS)[number];

/** Presets of earlier drafts (Relax, Strict, Custom): a stored row that names one is read as the template. */
export const LEGACY_PRESETS = [...PII_TIERS, "custom"] as const;
export type LegacyPreset = (typeof LEGACY_PRESETS)[number];

export const PII_GROUPS = [
  { id: "contact", label: "Contact" },
  { id: "personal", label: "Personal fields" },
  { id: "financial", label: "Financial" },
  { id: "government", label: "Government IDs" },
  { id: "secret", label: "Secrets and keys" },
  { id: "network", label: "Network and location" },
  { id: "device", label: "Devices and vehicles" },
] as const;
export type PiiGroup = (typeof PII_GROUPS)[number]["id"];

/** How the Partial mask style shows a value of this type. `label`: it has no partial form. */
export type PartialKind = "email" | "last4" | "last2" | "initial" | "ip" | "label";

interface Entry {
  id: string;
  group: PiiGroup;
  label: string;
  /** The text between the brackets: `[EMAIL]`. */
  placeholder: string;
  since: PiiTier;
  partial: PartialKind;
  found: "pattern" | "field" | "intro";
  /** A made-up value the rules find, with the context word it needs. */
  example: string;
}

/** Made of parts, so that no scanner reads a sample as a leaked key. */
const sample = (...parts: string[]) => parts.join("");

const id = (
  code: string,
  label: string,
  example: string,
  partial: PartialKind = "last4",
): Omit<Entry, "id"> & { id: string } => ({
  id: code,
  group: "government",
  label,
  placeholder: code,
  since: "relaxed",
  partial,
  found: "pattern",
  example,
});

export const PII_TYPES = [
  {
    id: "EMAIL",
    group: "contact",
    label: "Email addresses",
    placeholder: "EMAIL",
    since: "strict",
    partial: "email",
    found: "pattern",
    example: "ana.rios@example.com",
  },
  {
    id: "PHONE",
    group: "contact",
    label: "Phone numbers",
    placeholder: "PHONE",
    since: "strict",
    partial: "last2",
    found: "pattern",
    example: "+34 612 345 678",
  },
  {
    id: "PERSON_NAME",
    group: "personal",
    label: "Names",
    placeholder: "NAME",
    since: "strict",
    partial: "initial",
    found: "intro",
    example: '{"first_name": "Ana", "last_name": "Rios"}',
  },
  {
    id: "ADDRESS",
    group: "personal",
    label: "Street addresses",
    placeholder: "ADDRESS",
    since: "strict",
    partial: "label",
    found: "field",
    example: '{"address": "Calle Mayor 12"}',
  },
  {
    id: "POSTAL_CODE",
    group: "personal",
    label: "Postal codes",
    placeholder: "POSTAL_CODE",
    since: "strict",
    partial: "label",
    found: "field",
    example: '{"postal_code": "28013"}',
  },
  {
    id: "CITY",
    group: "personal",
    label: "Cities",
    placeholder: "CITY",
    since: "strict",
    partial: "label",
    found: "field",
    example: '{"city": "Madrid"}',
  },
  {
    id: "DATE_OF_BIRTH",
    group: "personal",
    label: "Dates of birth",
    placeholder: "DATE_OF_BIRTH",
    since: "strict",
    partial: "label",
    found: "pattern",
    example: "born 1985-12-10",
  },
  {
    id: "CREDIT_CARD",
    group: "financial",
    label: "Card numbers",
    placeholder: "CARD",
    since: "relaxed",
    partial: "last4",
    found: "pattern",
    example: "4111 1111 1111 1111",
  },
  {
    id: "CARD_CVV",
    group: "financial",
    label: "Card security codes",
    placeholder: "CVV",
    since: "relaxed",
    partial: "label",
    found: "pattern",
    example: "CVV 123",
  },
  {
    id: "CARD_EXPIRY",
    group: "financial",
    label: "Card expiry dates",
    placeholder: "CARD_EXPIRY",
    since: "relaxed",
    partial: "label",
    found: "pattern",
    example: "exp 08/27",
  },
  {
    id: "IBAN",
    group: "financial",
    label: "IBANs",
    placeholder: "IBAN",
    since: "relaxed",
    partial: "last4",
    found: "pattern",
    example: "DE89 3704 0044 0532 0130 00",
  },
  {
    id: "BANK_ACCOUNT",
    group: "financial",
    label: "Bank account, routing and SWIFT numbers",
    placeholder: "BANK_ACCOUNT",
    since: "relaxed",
    partial: "last4",
    found: "pattern",
    example: "account number 12345678",
  },
  {
    id: "CRYPTO_ADDRESS",
    group: "financial",
    label: "Crypto wallet addresses",
    placeholder: "CRYPTO_ADDRESS",
    since: "strict",
    partial: "label",
    found: "pattern",
    example: "0x52908400098527886E0F7030069857D2E4169EE7",
  },
  id("US_SSN", "United States: SSN and ITIN", "536-90-4399"),
  id("UK_NINO", "United Kingdom: National Insurance number", "AB123456C", "label"),
  id("UK_NHS", "United Kingdom: NHS number", "NHS 943 476 5919"),
  id("DE_TAX_ID", "Germany: tax ID", "Steuer-ID 86095742719"),
  id("IT_FISCAL_CODE", "Italy: codice fiscale", "RSSMRA85T10A562S", "label"),
  id("ES_DNI", "Spain: DNI and NIE", "12345678Z", "label"),
  id("FR_NIR", "France: social security number", "1 84 12 76 451 089 46"),
  id("NL_BSN", "Netherlands: BSN", "BSN 111222333"),
  id("BE_NATIONAL_NUMBER", "Belgium: national number", "national number 85.07.30-033.28"),
  id("PL_PESEL", "Poland: PESEL", "PESEL 44051401359"),
  id("SE_PERSONNUMMER", "Sweden: personnummer", "811228-9874"),
  id("FI_HETU", "Finland: personal identity code", "131052-308T", "label"),
  id("CH_AHV", "Switzerland: AHV number", "756.9217.0769.85"),
  id("PT_NIF", "Portugal: NIF", "NIF 123456789"),
  id("TR_TCKN", "Türkiye: identity number", "TC kimlik 10000000146"),
  id("IN_AADHAAR", "India: Aadhaar", "Aadhaar 2341 2341 2346"),
  id("IN_PAN", "India: PAN", "PAN ABCPE1234F", "label"),
  id("BR_CPF", "Brazil: CPF and CNPJ", "529.982.247-25"),
  id("CA_SIN", "Canada: SIN", "SIN number 046 454 286"),
  id("AU_TFN", "Australia: tax file number", "TFN 123 456 782"),
  id("SG_NRIC", "Singapore: NRIC", "S1234567D", "label"),
  id("KR_RRN", "South Korea: resident registration number", "900101-1234568"),
  id("CN_RESIDENT_ID", "China: resident identity number", "11010519491231002X"),
  id("ZA_ID", "South Africa: ID number", "ID number 8001015009087"),
  id("CL_RUT", "Chile: RUT", "12.345.678-5", "label"),
  id("MX_CURP", "Mexico: CURP", "GOMC850612HDFRRL09", "label"),
  id("PASSPORT", "Passport numbers", "passport L898902C3", "label"),
  id("DRIVER_LICENSE", "Driver license numbers", "driver license D1234567", "label"),
  {
    id: "API_KEY",
    group: "secret",
    label: "API keys of known providers",
    placeholder: "API_KEY",
    since: "relaxed",
    partial: "label",
    found: "pattern",
    example: sample("sk_", "live_", "Ex4mpleKeyN0tReal7Qw9Zr2Lp"),
  },
  {
    id: "AUTH_TOKEN",
    group: "secret",
    label: "Access tokens (JWT, Bearer)",
    placeholder: "TOKEN",
    since: "relaxed",
    partial: "label",
    found: "pattern",
    example: sample(
      "Bearer ",
      "eyJ",
      "hbGciOiJIUzI1NiJ9",
      ".eyJ",
      "zdWIiOiIxMjM0NTY3ODkwIn0",
      ".dBjf",
    ),
  },
  {
    id: "PRIVATE_KEY",
    group: "secret",
    label: "Private keys",
    placeholder: "PRIVATE_KEY",
    since: "relaxed",
    partial: "label",
    found: "pattern",
    example: sample(
      "-----BEGIN ",
      "PRIVATE KEY-----\n",
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
      "\n-----END ",
      "PRIVATE KEY-----",
    ),
  },
  {
    id: "SECRET",
    group: "secret",
    label: "Passwords and other credentials",
    placeholder: "SECRET",
    since: "relaxed",
    partial: "label",
    found: "pattern",
    example: sample("pass", "word=", "Tr0ub4dor-3xx"),
  },
  {
    id: "IP_ADDRESS",
    group: "network",
    label: "IP addresses",
    placeholder: "IP",
    since: "strict",
    partial: "ip",
    found: "pattern",
    example: "203.0.113.42",
  },
  {
    id: "MAC_ADDRESS",
    group: "network",
    label: "MAC addresses",
    placeholder: "MAC",
    since: "strict",
    partial: "label",
    found: "pattern",
    example: "00:1A:2B:3C:4D:5E",
  },
  {
    id: "GEO_COORDINATES",
    group: "network",
    label: "Coordinates",
    placeholder: "COORDINATES",
    since: "strict",
    partial: "label",
    found: "pattern",
    example: "location 41.008240, 28.978359",
  },
  {
    id: "IMEI",
    group: "device",
    label: "IMEI numbers",
    placeholder: "IMEI",
    since: "strict",
    partial: "last4",
    found: "pattern",
    example: "IMEI 490154203237518",
  },
  {
    id: "VIN",
    group: "device",
    label: "Vehicle identification numbers",
    placeholder: "VIN",
    since: "strict",
    partial: "last4",
    found: "pattern",
    example: "VIN 1HGCM82633A004352",
  },
] as const satisfies readonly Entry[];

export type PiiType = (typeof PII_TYPES)[number]["id"];
export type PiiTypeInfo = Entry & { id: PiiType };

export const PII_TYPE_IDS: readonly PiiType[] = PII_TYPES.map((type) => type.id);

const BY_ID = new Map<string, PiiTypeInfo>(PII_TYPES.map((type) => [type.id, type]));

export function piiTypeInfo(type: PiiType): PiiTypeInfo {
  // Every `PiiType` is an id of the list above.
  return BY_ID.get(type) as PiiTypeInfo;
}

export function isPiiType(value: unknown): value is PiiType {
  return typeof value === "string" && BY_ID.has(value);
}

/** The types of one group, in list order. */
export function piiTypesOf(group: PiiGroup): PiiTypeInfo[] {
  return (PII_TYPES as readonly PiiTypeInfo[]).filter((type) => type.group === group);
}
