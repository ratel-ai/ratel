import { CONTEXT_ONLY, type PiiRule, SHAPED } from "@/lib/ingest/pii/rules/rule";

const URL_LOGIN_BEFORE = /:\/\/(?:[^\s/?#@]*:)?$/;

/** A date at the start of a match: `2024-01-15`, `2024/1/15`, `15.01.2024`. */
const DATE_START =
  /^(?:\d{4}([-./])(?:0?[1-9]|1[0-2])\1(?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])([-./])(?:0?[1-9]|1[0-2])\2\d{4})(?!\d)/;
/** A time right after a match: its last digits were the hour. */
const TIME_AFTER = /^:\d{2}/;

export const CONTACT_RULES: readonly PiiRule[] = [
  {
    id: "EMAIL",
    type: "EMAIL",
    // Letters of any alphabet: `josé.núñez@correo.example.es` is one address, not the end of one.
    // It may start with `_` and hold `'` (`o'brien@`); after `--` the address is what follows.
    re: /(?<![\p{L}\p{N}_.+])[\p{L}\p{N}_][\p{L}\p{N}._%+'-]{0,63}@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.){1,8}\p{L}{2,24}(?![\p{L}\p{N}_-])/gu,
    // A team mailbox (`info@`, `support@`) is masked like any other: it is how a small business
    // is reached, and one email in three in real telemetry is one.
    validate: (_match, at) =>
      // `postgres://app:pass@db.internal` and `ssh://git@host.example`: a login, not a mailbox.
      !URL_LOGIN_BEFORE.test(at.text.slice(Math.max(0, at.index - 96), at.index)),
    confidence: SHAPED,
  },
  {
    // In a query string: `?email=ana%40example.com`.
    id: "EMAIL_ENCODED",
    type: "EMAIL",
    re: /(?<![\w.+%-])[A-Za-z0-9][A-Za-z0-9._+-]{0,63}%40(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z]{2,24}(?![\w-])/g,
    confidence: SHAPED,
  },
  {
    id: "PHONE_E164",
    type: "PHONE",
    // After a period too: "Tel.+34 912 345 678" in a search result.
    re: /(?<![\w+])\+[1-9]\d{0,2}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d(?:[ .-]?\d){5,13}(?!\d)/g,
    digits: true,
    confidence: SHAPED,
  },
  {
    // `00` for `+`, as it is dialled in most of the world. Written in groups: a run of digits
    // that starts with two zeros is an order number as often as a phone.
    id: "PHONE_00",
    type: "PHONE",
    re: /(?<![\w+.-])00[1-9]\d{0,2}[ .-]\d(?:[ .-]?\d){6,12}(?![\w-])/g,
    digits: true,
    confidence: SHAPED,
  },
  {
    id: "PHONE_NANP",
    type: "PHONE",
    re: /(?<![\w.-])(?:\(\d{3}\)[ ]?|\d{3}[.-])\d{3}[.-]\d{4}(?![\w-])/g,
    digits: true,
    confidence: SHAPED,
  },
  {
    // A national number has no shape that a quantity or an order number does not also have.
    id: "PHONE_LOCAL",
    type: "PHONE",
    re: /(?<![\w+.-])\(?0?\d{2,4}\)?(?:[ .-]?\d{2,4}){2,4}(?![\w-])/g,
    validate: (match, at) => {
      const count = match.replace(/\D/g, "").length;
      if (count < 7 || count > 13) return false;
      // "Phone call started 2024-01-15 10:30:00": a date and an hour, not a number to call.
      if (DATE_START.test(match.replace(/^\(/, ""))) return false;
      const end = at.index + match.length;
      return !TIME_AFTER.test(at.text.slice(end, end + 3));
    },
    context: [
      "phone",
      "tel",
      "tel.",
      "tél",
      "tlf",
      "telephone",
      "telemóvel",
      "telemovel",
      "mobile",
      "cell",
      "whatsapp",
      "fax",
      "call me",
      "my number",
      "contact number",
      "llámame",
      "llamame",
      "mi número",
      "mi numero",
      "rufnummer",
      "ruf mich",
      "chiamami",
      "appelez",
      "me ligue",
      "telefon",
      "telefono",
      "teléfono",
      "telefone",
      "téléphone",
      "celular",
      "móvil",
      "movil",
      "cellulare",
      "handy",
      "portable",
    ],
    needs: "always",
    digits: true,
    confidence: CONTEXT_ONLY,
  },
];
