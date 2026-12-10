import { CREDENTIAL_NAME } from "@/lib/ingest/otlp-raw/credential-keys";
import type { PiiType } from "@/lib/ingest/pii/catalogue";
import type { Segment } from "@/lib/ingest/pii/types";

/**
 * Field names that say what their value is: `{"first_name": "Ana"}` holds a name, whatever the
 * name looks like. This is how the rules find names, addresses, cities and postal codes: only as
 * the value of a named field, never in free text.
 *
 * Names are compared in one form: `fullName`, `full-name` and `full_name` are `full_name`, and a
 * trailing number is dropped (`addressLine2`). A longer name is read by its ending, so
 * `billing_address` is an address and `customer_email` an email.
 */

const FIELDS: readonly (readonly [PiiType, readonly string[]])[] = [
  ["EMAIL", ["email", "e_mail", "email_address", "mail"]],
  [
    "PHONE",
    [
      "phone",
      "phone_number",
      "phone_no",
      "mobile",
      "mobile_number",
      "mobile_phone",
      "cell_phone",
      "cellphone",
      "telephone",
      "tel",
      "whatsapp",
      "fax",
      "msisdn",
      "telefono",
      "telefone",
      "celular",
    ],
  ],
  [
    "PERSON_NAME",
    [
      "first_name",
      "last_name",
      "full_name",
      "middle_name",
      "given_name",
      "family_name",
      "surname",
      "maiden_name",
      "display_name",
      "customer_name",
      "contact_name",
      "client_name",
      "owner_name",
      "recipient_name",
      "sender_name",
      "firstname",
      "lastname",
      "fullname",
      "nombre",
      "nombre_completo",
      "apellido",
      "apellidos",
      "cognome",
      "sobrenome",
      "vorname",
      "nachname",
      "prenom",
    ],
  ],
  [
    "ADDRESS",
    [
      "address",
      "street",
      "street_address",
      "address_line",
      "addr",
      "direccion",
      "indirizzo",
      "endereco",
      "adresse",
      "strasse",
    ],
  ],
  ["CITY", ["city", "town", "ciudad", "citta", "cidade", "ville", "stadt"]],
  [
    "POSTAL_CODE",
    ["postal_code", "postcode", "post_code", "zip", "zip_code", "zipcode", "codigo_postal", "plz"],
  ],
  [
    "DATE_OF_BIRTH",
    [
      "dob",
      "date_of_birth",
      "birth_date",
      "birthdate",
      "birthday",
      "fecha_nacimiento",
      "data_nascita",
      "data_nascimento",
      "geburtsdatum",
      "date_naissance",
    ],
  ],
  ["CREDIT_CARD", ["card_number", "cardnumber", "cc_number", "credit_card", "credit_card_number"]],
  ["CARD_CVV", ["cvv", "cvc", "cvv2", "security_code"]],
  ["IBAN", ["iban"]],
  [
    "BANK_ACCOUNT",
    ["account_number", "routing_number", "sort_code", "bank_account", "swift", "bic"],
  ],
  ["US_SSN", ["ssn", "social_security", "social_security_number"]],
  ["PASSPORT", ["passport", "passport_number", "passport_no"]],
  [
    "DRIVER_LICENSE",
    ["driver_license", "drivers_license", "driving_licence", "license_number", "licence_number"],
  ],
  ["IP_ADDRESS", ["ip", "ip_address", "ip_addr", "client_ip", "remote_ip", "remote_addr"]],
  ["GEO_COORDINATES", ["latitude", "longitude", "lat", "lng", "lon"]],
];

const BY_NAME = new Map<string, PiiType>(
  FIELDS.flatMap(([type, names]) => names.map((name) => [name, type] as const)),
);

/** An ending that is in the list, under a name that is not about a person. */
const NOT_PERSONAL = new Set([
  "mac_address",
  "wallet_address",
  "contract_address",
  "server_address",
  "client_address",
  "host_address",
  "peer_address",
  "bind_address",
  "listen_address",
  "memory_address",
  "web_address",
  "site_address",
  "token_address",
]);

/**
 * Names that end like a credential's and hold a page of results: `next_page_token`, `cursor`.
 * Paging through an API is not signing in to it, and the value is what a reader follows.
 */
export const PAGING_NAME = /(^|_)(page_token|continuation_token|sync_token|cursor)$/;

/** More names for a credential than the raw view's list has. */
const MORE_CREDENTIALS = /(^|_)(jwt|otp|passcode|pin_code|bearer|session_key|signing_key)$/;

/** Span attribute namespaces that describe a person. Elsewhere `address` is a host. */
const PERSON_NAMESPACES = new Set([
  "user",
  "enduser",
  "customer",
  "contact",
  "person",
  "profile",
  "member",
  "patient",
  "employee",
  "lead",
  "recipient",
]);

/** A value that says "nothing here". */
const EMPTY_VALUE = /^(?:|null|none|nil|n\/?a|unknown|undefined|true|false|-+|[*x•.]+)$/i;
/** What redaction itself wrote. */
const PLACEHOLDER = /^\[[A-Z_]+(?:_[0-9a-f]{4,32})?\]$/;

/** Types whose value must hold a digit to be one. */
const NEEDS_DIGIT: ReadonlySet<PiiType> = new Set<PiiType>([
  "PHONE",
  "POSTAL_CODE",
  "DATE_OF_BIRTH",
  "CREDIT_CARD",
  "CARD_CVV",
  "IBAN",
  "BANK_ACCOUNT",
  "US_SSN",
  "PASSPORT",
  "DRIVER_LICENSE",
  "IP_ADDRESS",
  "GEO_COORDINATES",
]);

/** A field next to `name` that says the object is about a person. */
const PERSON_SIBLINGS: ReadonlySet<PiiType> = new Set<PiiType>([
  "EMAIL",
  "PHONE",
  "ADDRESS",
  "DATE_OF_BIRTH",
  "PERSON_NAME",
]);

/** An object under one of these names is a place or a company: its `name` is not a person. */
const NOT_A_PERSON =
  /(^|_)(store|shop|compan(?:y|ies)|organi[sz]ation|org|merchant|vendor|supplier|seller|business|restaurant|hotel|branch|office|venue|place|location|product|item|brand|bank|clinic|hospital|school|team|project|workspace|tenant|carrier|provider|agency|repo|repository|file|tool|model|package|service|function|app|host|server|domain|event|channel|campaign|page|group|bucket|table|column|field|plan|device|agent|skill)s?$/;

/** Names that a thing has as often as a person: `repo_full_name`, `model_display_name`. */
const SHARED_NAMES = new Set(["full_name", "fullname", "display_name", "nombre"]);

/** A host, a URL or a wallet under `address`: where a machine is, not where a person lives. */
const NOT_A_STREET = /[.:/@]|^0x/;

const CACHE_LIMIT = 5000;
const cache = new Map<string, PiiType | "name" | null>();

/** `fullName`, `full-name`, `user.full_name` and `full_name2` as `full_name`. */
export function fieldName(key: string): string {
  const last = key.slice(key.lastIndexOf(".") + 1);
  return last
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase()
    .replace(/_?\d+$/, "")
    .replace(/^_+|_+$/g, "");
}

/** What a field of this name holds: a type, the ambiguous `name`, or nothing known. */
function lookUp(key: string): PiiType | "name" | null {
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const name = fieldName(key);
  let found: PiiType | "name" | null = null;
  if (name === "name") found = "name";
  else if (PAGING_NAME.test(name)) found = null;
  else if (CREDENTIAL_NAME.test(name) || MORE_CREDENTIALS.test(name)) found = "SECRET";
  else {
    for (let rest = name; rest; ) {
      if (NOT_PERSONAL.has(rest)) break;
      // `emails`, `phones`, `addresses`: a list of them.
      const type =
        BY_NAME.get(rest) ??
        BY_NAME.get(rest.replace(/e?s$/, "")) ??
        BY_NAME.get(rest.replace(/s$/, ""));
      if (type) {
        const owner = name.slice(0, Math.max(0, name.length - rest.length - 1));
        if (!(SHARED_NAMES.has(rest) && owner && NOT_A_PERSON.test(owner))) found = type;
        break;
      }
      const cut = rest.indexOf("_");
      if (cut < 0) break;
      rest = rest.slice(cut + 1);
    }
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, found);
  return found;
}

/** The type a field name gives a value of its own: no scope, so `name` gives none. */
export function fieldNameType(key: string): PiiType | null {
  const found = lookUp(key);
  return found === "name" ? null : found;
}

/** Whether `value` can be of the type its field name says. */
export function fitsField(type: PiiType, value: string): boolean {
  const text = value.trim();
  if (EMPTY_VALUE.test(text) || PLACEHOLDER.test(text)) return false;
  if (type === "EMAIL") return text.includes("@");
  if (type === "PHONE") return text.replace(/\D/g, "").length >= 5;
  if (type === "ADDRESS") return /\s/.test(text) || !NOT_A_STREET.test(text);
  if (NEEDS_DIGIT.has(type)) return /\d/.test(text);
  return true;
}

/**
 * The type that a segment's field name gives its whole value, or null.
 *
 * `name` alone is a tool name or a schema name far more often than a person: it counts only in an
 * object that also has a field about a person (an email, a phone), and that does not sit under a
 * name for a place or a company (`store`, `merchant`).
 */
export function fieldType(segment: Segment): PiiType | null {
  if (segment.key === null) return null;
  const found = lookUp(segment.key);
  if (found === null) return null;
  if (segment.numeric && (found === "SECRET" || found === "name")) return null;
  let type: PiiType;
  if (found === "name") {
    if (segment.topLevel || !segment.scope) return null;
    if (segment.scope.name !== null && NOT_A_PERSON.test(fieldName(segment.scope.name)))
      return null;
    const personal = segment.scope.keys.some((key) => {
      const sibling = lookUp(key);
      return sibling !== null && sibling !== "name" && PERSON_SIBLINGS.has(sibling);
    });
    if (!personal) return null;
    type = "PERSON_NAME";
  } else {
    type = found;
  }
  if (segment.topLevel && type !== "SECRET") {
    const namespace = segment.key.slice(0, Math.max(0, segment.key.indexOf(".")));
    if (!PERSON_NAMESPACES.has(namespace)) return null;
  }
  return fitsField(type, segment.text) ? type : null;
}

/** `"first_name": "Ana"` in text that is not JSON as a whole: a cut prompt, a message around JSON. */
export const FIELD_IN_TEXT =
  /(\\?"([A-Za-z_][\w.-]{0,60})\\?"\s*:\s*)(?:\\?"([^"\\\n]{1,300})(?:\\?"|$)|(-?\d[\d.]{3,30})(?![\w.]))/g;
