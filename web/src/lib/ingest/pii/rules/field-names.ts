import { CREDENTIAL_NAME } from "@/lib/ingest/otlp-raw/credential-keys";
import type { PiiType } from "@/lib/ingest/pii/catalogue";
import type { Scope, Segment } from "@/lib/ingest/pii/types";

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
      "nombres",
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
      "ship_to",
      "shipping_to",
      "deliver_to",
      "delivery_to",
      "bill_to",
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
 * Names that end like a credential's and hold a page of results: `next_page_token`, `nextToken`.
 * Paging through an API is not signing in to it, and the value is what a reader follows. Not
 * `previous_token`: an API that rotates its tokens has the old credential there.
 */
export const PAGING_NAME = /(^|_)((?:page|continuation|sync|next)_token|cursor)$/;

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

/**
 * A field next to `name` that says the object is about a person. Not an address: an order has the
 * name of what was bought next to where it goes, and a shop has one too.
 */
const PERSON_SIBLINGS: ReadonlySet<Found> = new Set<Found>([
  "EMAIL",
  "PHONE",
  "DATE_OF_BIRTH",
  "PERSON_NAME",
]);

/**
 * Numbers that only a person has. The key must say so: software has a `license_number`, and a trip
 * has `requires_passport`.
 */
const ID_NUMBERS: ReadonlySet<Found> = new Set<Found>(["US_SSN", "PASSPORT", "DRIVER_LICENSE"]);
/** Numbers of who pays: next to `full_name` it is a person's, next to `name` often a company's. */
const PAYER_NUMBERS: ReadonlySet<Found> = new Set<Found>(["IBAN", "BANK_ACCOUNT", "CREDIT_CARD"]);
/** A question about the document, and the number of a bank itself. */
const NOT_A_NUMBER =
  /^(?:is|has|needs?|requires?|accepts?|supports?|allows?|valid)_|(^|_)(?:swift|bic|routing_number|sort_code)$/;
const FULL_NAME = /(^|_)full_?name$/;

/** Whether a field next to the name `key` holds a number that says the record is a person's. */
function isPersonsNumber(sibling: string, found: Found, key: string): boolean {
  const id = ID_NUMBERS.has(found);
  if (!id && !PAYER_NUMBERS.has(found)) return false;
  const name = fieldName(sibling);
  if (NOT_A_NUMBER.test(name)) return false;
  if (FULL_NAME.test(fieldName(key))) return true;
  return id && (found !== "DRIVER_LICENSE" || name.includes("driv"));
}

/** An object under one of these names is a place or a company: its `name` is not a person. */
const NOT_A_PERSON =
  /(^|_)(store|shop|compan(?:y|ies)|organi[sz]ation|org|merchant|vendor|supplier|seller|business|restaurant|hotel|branch|office|venue|place|location|product|item|brand|bank|clinic|hospital|school|team|project|workspace|tenant|carrier|provider|agency|repo|repository|file|tool|model|package|service|function|app|host|server|domain|event|channel|campaign|page|group|bucket|table|column|field|plan|device|agent|skill)s?$/;

/**
 * Names that a thing has as often as a person: the `display_name` of an ad network, the `full_name`
 * of a repository. Like `name`, they need a record about a person.
 */
const SHARED_NAMES = new Set(["full_name", "fullname", "display_name", "nombre"]);

/** What a person is called in a record: `user_display_name`, `{"customer": {"full_name": …}}`. */
const PERSON_WORD =
  /(^|_)(user|enduser|customer|contact|person|people|profile|member|patient|employee|lead|recipient|receiver|owner|author|sender|assignee|creator|reporter|manager|guest|client|student|driver|candidate|applicant|attendee|participant|subscriber|buyer|passenger|holder|signer|beneficiary|caller)s?$/;

/** Who pays or who receives: `{"billing": {"name": …, "address": …}}`. */
const SENDS_TO_PERSON = /(^|_)(?:billing|shipping|delivery)(?:_(?:details|info|contact))?$/;

/** A name for traffic from phones as often as for a phone number: `{"desktop": 9, "mobile": 4}`. */
const MOBILE = /(^|_)mobile$/;
/** A field next to `mobile` that says the record counts devices. */
const DEVICE = /(^|_)(desktop|tablet)$/;
/** A number with decimals, thousands separators or a minus: an amount, not a phone number. */
const AMOUNT = /^-|^\d+\.\d+$|^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
/** Fewer digits than this with nothing between them are a count. */
const MOBILE_DIGITS = 8;

/** A host, a URL or a wallet under `address`: where a machine is, not where a person lives. */
const NOT_A_STREET = /[.:/@]|^0x/;

/** Fields next to a city that say the record is about a person, or about where one is. */
const CITY_SIBLINGS: ReadonlySet<Found> = new Set<Found>([
  ...PERSON_SIBLINGS,
  "ADDRESS",
  "POSTAL_CODE",
  "IP_ADDRESS",
]);
/** What stands before a city that is a part of an address: `billing_city`, `{"shipping": {…}}`. */
const ADDRESS_WORD = /(^|_)(address|billing|bill|shipping|ship|delivery|home|birth|residence)$/;
/** An object that only says where something is: what holds it says whose place it is. */
const LOCATION = /(^|_)(location|geo|geoip|place)$/;

/**
 * One run of plain characters with a digit in it, `CUST-1042`: an id of an address, not one. A
 * house number with its letter, `221B`, is a part of an address.
 */
const ADDRESS_ID = /^(?!\d{1,4}[A-Za-z]$)(?=.*\d)[\x21-\x7e]+$/;
/** A field that holds a customer's id or the name of a place as often as an address. */
const SENT_TO = /(^|_)(?:ship|shipping|deliver|delivery|bill)_to$/;

/** Whether a field says where something is sent: `ship_to`, `deliver_to`. */
export function isSentTo(key: string): boolean {
  return SENT_TO.test(fieldName(key));
}

const CACHE_LIMIT = 5000;
/** A type; a name that is a person's only in a record about one (`name`, a shared name); or nothing. */
type Found = PiiType | "name" | "shared" | null;
const cache = new Map<string, Found>();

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

/** A shared name with what stands before it: `user_display_name`, `repo_full_name`, `user.fullName`. */
function sharedName(key: string, prefix: string): Found {
  const owner = prefix || fieldName(key.slice(0, Math.max(0, key.lastIndexOf("."))));
  if (owner && NOT_A_PERSON.test(owner)) return null;
  return PERSON_WORD.test(owner) ? "PERSON_NAME" : "shared";
}

/** What a field of this name holds: a type, a name of a person or a thing, or nothing known. */
function lookUp(key: string): Found {
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const name = fieldName(key);
  let found: Found = null;
  if (name === "name") found = "name";
  else if (PAGING_NAME.test(name)) found = null;
  else if (CREDENTIAL_NAME.test(name) || MORE_CREDENTIALS.test(name)) found = "SECRET";
  else {
    for (let rest = name; rest; ) {
      if (NOT_PERSONAL.has(rest)) break;
      // `emails`, `phones`, `addresses`: a list of them.
      const known = [rest, rest.replace(/e?s$/, ""), rest.replace(/s$/, "")].find((one) =>
        BY_NAME.has(one),
      );
      if (known !== undefined) {
        found = SHARED_NAMES.has(known)
          ? sharedName(key, name.slice(0, Math.max(0, name.length - rest.length - 1)))
          : (BY_NAME.get(known) ?? null);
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

/** The type a field name gives a value of its own: no scope, so `name` and `full_name` give none. */
export function fieldNameType(key: string): PiiType | null {
  const found = lookUp(key);
  return found === "name" || found === "shared" ? null : found;
}

/** Whether Ratel knows the name as a field's, whatever the record around it: `Full Name`, `city`. */
export function isKnownField(key: string): boolean {
  return lookUp(key) !== null;
}

/** Whether a value under `mobile` can be a phone number, and not a count. */
function isMobileNumber(text: string): boolean {
  if (AMOUNT.test(text)) return false;
  return !/^\d+$/.test(text) || text.length >= MOBILE_DIGITS;
}

/**
 * Whether a city is a person's, or part of an address. A project, an event and a market have a
 * city too, and say nothing about anyone.
 */
function isPersonalCity(key: string, scope: Scope | null): boolean {
  const owner = fieldName(key).replace(/_?[a-z]+$/, "");
  if (PERSON_WORD.test(owner) || ADDRESS_WORD.test(owner)) return true;
  for (let at = scope; at; at = at.parent) {
    const holder = at.name === null ? "" : fieldName(at.name);
    if (PERSON_WORD.test(holder) || ADDRESS_WORD.test(holder)) return true;
    if (at.name !== null && lookUp(at.name) === "ADDRESS") return true;
    if (at.keys.some((name) => CITY_SIBLINGS.has(lookUp(name)))) return true;
    if (!LOCATION.test(holder)) return false;
  }
  return false;
}

/** Whether `value` can be of the type its field name says. */
export function fitsField(type: PiiType, value: string, key: string): boolean {
  const text = value.trim();
  if (EMPTY_VALUE.test(text) || PLACEHOLDER.test(text)) return false;
  if (type === "EMAIL") return text.includes("@");
  if (type === "PHONE") {
    if (text.replace(/\D/g, "").length < 5) return false;
    return !MOBILE.test(fieldName(key)) || isMobileNumber(text);
  }
  if (type === "ADDRESS") {
    if (ADDRESS_ID.test(text)) return false;
    if (SENT_TO.test(fieldName(key))) return /\d/.test(text);
    return /\s/.test(text) || !NOT_A_STREET.test(text);
  }
  if (type === "CITY") return /\p{L}/u.test(text);
  if (NEEDS_DIGIT.has(type)) return /\d/.test(text);
  return true;
}

/**
 * The type that a segment's field name gives its whole value, or null.
 *
 * `name` alone is a tool name or a schema name far more often than a person: it counts only in an
 * object that also has a field about a person (an email, a phone, a passport), and that does not
 * sit under a name for a place or a company (`store`, `merchant`). `display_name` and `full_name`
 * are read the same way, and also count in an object named after a person (`user`, `customer`).
 */
export function fieldType(segment: Segment): PiiType | null {
  if (segment.key === null) return null;
  const own = segment.key;
  const found = lookUp(own);
  if (found === null) return null;
  const either = found === "name" || found === "shared";
  if (segment.numeric && (found === "SECRET" || either)) return null;
  let type: PiiType;
  if (either) {
    if (segment.topLevel || !segment.scope) return null;
    const holder = segment.scope.name === null ? "" : fieldName(segment.scope.name);
    if (NOT_A_PERSON.test(holder)) return null;
    const person = PERSON_WORD.test(holder);
    // In the object of a person or of an address, an address says that someone lives there.
    const home =
      person || (segment.scope.name !== null && lookUp(segment.scope.name) === "ADDRESS");
    const receiver = SENDS_TO_PERSON.test(holder);
    const personal =
      (found === "shared" && person) ||
      segment.scope.keys.some((key) => {
        const sibling = lookUp(key);
        // Two names that a thing can have do not make it a person.
        return (
          PERSON_SIBLINGS.has(sibling) ||
          isPersonsNumber(key, sibling, own) ||
          ((home || receiver) && sibling === "ADDRESS") ||
          (receiver && sibling === "POSTAL_CODE")
        );
      });
    if (!personal) return null;
    type = "PERSON_NAME";
  } else {
    type = found;
  }
  if (type === "PHONE" && MOBILE.test(fieldName(segment.key))) {
    if (segment.scope?.keys.some((key) => DEVICE.test(fieldName(key)))) return null;
  }
  if (type === "CITY" && !segment.topLevel && !isPersonalCity(segment.key, segment.scope)) {
    return null;
  }
  if (segment.topLevel && type !== "SECRET") {
    const namespace = segment.key.slice(0, Math.max(0, segment.key.indexOf(".")));
    if (!PERSON_NAMESPACES.has(namespace)) return null;
  }
  return fitsField(type, segment.text, segment.key) ? type : null;
}

/** `"first_name": "Ana"` in text that is not JSON as a whole: a cut prompt, a message around JSON. */
export const FIELD_IN_TEXT =
  /(\\?"([A-Za-z_][\w.-]{0,60})\\?"\s*:\s*)(?:\\?"([^"\\\n]{1,300})(?:\\?"|$)|(-?\d[\d.]{3,30})(?![\w.]))/g;
