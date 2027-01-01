import {
  aba,
  base58check,
  card,
  iban,
  ibanLength,
  maestroOnly,
  nanoChecksum,
} from "@/lib/ingest/pii/rules/checksums";
import { fieldName } from "@/lib/ingest/pii/rules/field-names";
import {
  CHECKED,
  CONTEXT_ONLY,
  type MatchPlace,
  type PiiRule,
  SHAPED,
  secondGroup,
} from "@/lib/ingest/pii/rules/rule";

/**
 * The pattern takes every group of four that follows, also the words after an IBAN written in
 * capitals. The country says how long the number is: the match is cut there.
 */
function ibanRange(match: RegExpMatchArray): readonly [number, number] | null {
  const text = match[0];
  const length = ibanLength(text.slice(0, 2));
  if (!length) return null;
  let seen = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[A-Za-z0-9]/.test(text[i])) continue;
    seen++;
    if (seen === length) return /[A-Za-z0-9]/.test(text[i + 1] ?? "") ? null : [0, i + 1];
  }
  return null;
}

/** A card number as it is typed or printed, with a space and more digits after it. */
const CARD_THEN_DIGITS =
  /^(?:\d{13,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{4}|\d{4}([ -])\d{6}\2\d{5})(?= \d)/;

/**
 * The pattern also takes the first digits of what follows a space: the month in
 * `4111 1111 1111 1111 08/27`. When the whole is no card, the match is cut after the number.
 */
function cardRange(match: RegExpMatchArray): readonly [number, number] {
  const whole = match[0];
  const number = card(whole) ? undefined : CARD_THEN_DIGITS.exec(whole)?.[0];
  return [0, number !== undefined && card(number) ? number.length : whole.length];
}

/** A word that says the number after it is a card. */
const CARD_WORD =
  /(?<![\p{L}\p{N}])(?:(?:credit|debit)?[ _-]?cards?(?:[ _-]?(?:no|nr|num|number))?|cc|pan|visa|mastercard|amex|maestro|credit|debit|tarjetas?|(?:kredit)?karten?(?:nummer|nr)?|cartes?|cart(?:ão|ao|ões|oes)|carta|kart)(?![\p{L}\p{N}])/iu;
/** How far before the number the word may stand. */
const WORD_BEFORE = 60;

/** What is printed next to a card number: a security code, or a month and a year. */
const CARD_AFTER =
  /(?<![a-z])(?:cvv|cvc)2?(?![a-z])|(?<![\d/-])(?:0?[1-9]|1[0-2])\s?\/\s?(?:20)?\d{2}(?![\d/-])/i;
const AFTER = 30;
/** "… is my card number". Not `… business_card.png`, nor "… is the card id". */
const CARD_WORD_AFTER =
  /^["')\]]?,?\s+(?:is|was|es|ist|est|è|é|for|on)\s+(?:(?:my|the|your|his|her|our|their|new|old|mi|el|la|su|meine|die|ma|mon|le|minha|meu|o|a|mia|il|número|numero|numéro|de|di|da|do|della|number|of)\s+){0,5}(?:(?:credit|debit)[ -]?)?(?:cards?|visa|mastercard|amex|tarjeta|(?:kredit)?karten?(?:nummer|nr)?|carte|cart(?:ão|ao)|carta)(?![\p{L}\p{N}]|[ _-]?(?:id|image|file|photo|post)|[._-]\p{L})/iu;
const WORD_AFTER = 80;

/** A field for a card (`card`, `cardNo`, `pan`), or for what stands next to its number. */
const CARD_FIELD = /(^|_)(?:card(?:no|nr|num|number)?|cc|ccnum|pan|visa|mastercard|amex)(_|$)/;
const CARD_SIBLING =
  /^(?:card_)?(?:cvv|cvc|security_code|exp|expiry|expiration)(?:_(?:month|year|date))?$/;

/** `number` alone: of a card, an order or a house. What is around it says which. */
const NUMBER_FIELD = /^(?:number|num|no|nr)$/;
const PAYMENT = /^(?:payment|billing)(?:_(?:method|details?|info|source|instrument))?$/;
/** An object inside `payment` that is still the payment itself: `{"payment": {"details": …}}`. */
const PAYMENT_PART = /^(?:method|details?|info|source|instrument)$/;
/** A field next to `number` that only a card has. */
const NUMBER_SIBLING =
  /^(?:(?:card_?)?holder(?:_name)?|name_on_card|card_(?:type|brand|network|scheme|expiry))$/;
/** `"payment": {"method": "credit_card", "number": "` in text that is not JSON as a whole. */
const PAYMENT_IN_TEXT =
  /"(?:payment|billing)(?:_(?:method|details?|info|source|instrument))?\\?"\s*:\s*\{[^{}]*"(?:number|num|no|nr)\\?"\s*:\s*\\?"?$/i;
const PAYMENT_BEFORE = 200;

/** Whether a field called only `number` is in the object of a payment, or next to a card's holder. */
function isPaymentNumber({ key, scope }: MatchPlace): boolean {
  if (!key || !NUMBER_FIELD.test(fieldName(key))) return false;
  const dot = key.lastIndexOf(".");
  if (dot > 0 && PAYMENT.test(fieldName(key.slice(0, dot)))) return true;
  if (!scope) return false;
  if (scope.keys.some((name) => NUMBER_SIBLING.test(fieldName(name)))) return true;
  const holder = scope.name === null ? "" : fieldName(scope.name);
  if (PAYMENT.test(holder)) return true;
  const outer = scope.parent?.name;
  return !!outer && PAYMENT_PART.test(holder) && PAYMENT.test(fieldName(outer));
}

/** Whether the field that holds the number, or the object around it, is about a card. */
function inCardField({ key, scope }: MatchPlace): boolean {
  if (key && CARD_FIELD.test(fieldName(key))) return true;
  if (!scope) return false;
  if (scope.name !== null && CARD_FIELD.test(fieldName(scope.name))) return true;
  return scope.keys.some((name) => CARD_SIBLING.test(fieldName(name)));
}

/**
 * A number in the groups a card is printed in is a card. Sixteen digits in a row are also the id
 * of an image, a file, an ad or a post, and one in thirty of those passes the card checks: a list
 * of ids would lose some of them for good. So a run counts only when something says "card": a word
 * near it, an expiry date or a security code after it, its field, or the payment it is in.
 */
function isCard(match: string, at: MatchPlace): boolean {
  if (!card(match)) return false;
  const said = () =>
    CARD_WORD.test(at.text.slice(Math.max(0, at.index - WORD_BEFORE), at.index)) ||
    CARD_AFTER.test(at.text.slice(at.index + match.length, at.index + match.length + AFTER)) ||
    CARD_WORD_AFTER.test(
      at.text.slice(at.index + match.length, at.index + match.length + WORD_AFTER),
    ) ||
    PAYMENT_IN_TEXT.test(at.text.slice(Math.max(0, at.index - PAYMENT_BEFORE), at.index)) ||
    inCardField(at) ||
    isPaymentNumber(at);
  if (maestroOnly(match)) return said();
  return at.strict || /\D/.test(match) || said();
}

export const FINANCIAL_RULES: readonly PiiRule[] = [
  {
    id: "CREDIT_CARD",
    type: "CREDIT_CARD",
    // With dots only in the groups a card is printed in: a long decimal is not a card.
    re: /(?<![\w.-])(?:\d(?:[ -]?\d){12,18}|\d{4}\.\d{4}\.\d{4}\.\d{4}|\d{4}\.\d{6}\.\d{5})(?![\w-]|\.\d)/g,
    range: cardRange,
    validate: isCard,
    digits: true,
    confidence: CHECKED,
  },
  {
    id: "CARD_CVV",
    type: "CARD_CVV",
    re: /(?<![\w.-])\d{3,4}(?![\w-]|\.\d)/g,
    context: [
      "cvv",
      "cvc",
      "cvv2",
      "cvc2",
      "security code",
      "card code",
      "prüfziffer",
      "pruefziffer",
      "prüfnummer",
      "sicherheitscode",
      "código de seguridad",
      "codigo de seguridad",
      "codice di sicurezza",
      "cryptogramme",
      "código de segurança",
      "codigo de seguranca",
    ],
    needs: "always",
    digits: true,
    confidence: CONTEXT_ONLY,
  },
  {
    id: "CARD_EXPIRY",
    type: "CARD_EXPIRY",
    re: /(?<![\w/-])(?:0[1-9]|1[0-2])\s?[/-]\s?(?:20)?\d{2}(?![\w/-])/g,
    context: [
      "exp*",
      "valid thru",
      "valid until",
      "good thru",
      "caducidad",
      "vencimiento",
      "válida hasta",
      "valida hasta",
      "scadenza",
      "gültig bis",
      "gueltig bis",
      "ablaufdatum",
      "validade",
      "valable",
    ],
    needs: "always",
    digits: true,
    confidence: CONTEXT_ONLY,
  },
  {
    id: "IBAN",
    type: "IBAN",
    // Lower case too: people type `gb82west…` into a chat. Spaces between the groups and no
    // hyphens: the last two groups of a UUID are a Belgian IBAN to the check, once in 16,000.
    re: /(?<![A-Za-z0-9-])[A-Za-z]{2}\d{2}(?: ?[A-Za-z0-9]{4}){2,7}(?: ?[A-Za-z0-9]{1,3})?(?![A-Za-z0-9])/g,
    range: ibanRange,
    validate: iban,
    digits: true,
    confidence: CHECKED,
  },
  {
    id: "US_ROUTING",
    type: "BANK_ACCOUNT",
    re: /(?<!\d)\d{9}(?!\d)/g,
    validate: aba,
    context: ["routing", "aba", "rtn"],
    needs: "always",
    digits: true,
    confidence: CHECKED,
  },
  {
    // "Routing 021000021, account 000123456789": the routing number says which account this is.
    // `account` alone is also a customer account, so it does not count without it.
    id: "ACCOUNT_AFTER_ROUTING",
    type: "BANK_ACCOUNT",
    re: /(\b(?:routing|aba|rtn)(?:\s+(?:number|no\.?|#))?\s*[:#=]?\s*\d{9}\b[\s,;/|.-]*(?:and\s+)?(?:account|acct)\.?(?:\s+(?:number|no\.?|#))?\s*[:#=]?\s*)(\d(?:[ -]?\d){3,16})(?![\w-])/gi,
    range: secondGroup,
    digits: true,
    confidence: SHAPED,
  },
  {
    id: "BANK_ACCOUNT",
    type: "BANK_ACCOUNT",
    re: /(?<![\w-])\d(?:[ -]?\d){5,16}(?![\w-])/g,
    context: [
      "account number",
      "account no",
      "acct",
      "sort code",
      "hesap no",
      "kontonummer",
      "numero de cuenta",
      "número de cuenta",
      "numero di conto",
    ],
    needs: "always",
    digits: true,
    confidence: CONTEXT_ONLY,
  },
  {
    id: "SWIFT_BIC",
    type: "BANK_ACCOUNT",
    re: /(?<![A-Za-z0-9])[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?(?![A-Za-z0-9])/g,
    context: ["swift", "bic"],
    needs: "always",
    confidence: CONTEXT_ONLY,
  },
  {
    id: "BTC_ADDRESS",
    type: "CRYPTO_ADDRESS",
    re: /(?<![A-Za-z0-9])(?:bc1[ac-hj-np-z02-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})(?![A-Za-z0-9])/g,
    // A legacy address checks itself: an id that only looks like one does not pass.
    validate: (match) => match.startsWith("bc1") || base58check(match),
    digits: true,
    confidence: SHAPED,
  },
  {
    id: "NANO_ADDRESS",
    type: "CRYPTO_ADDRESS",
    // Nano (XNO): `nano_` (or the older `xrb_`), then 60 characters of its own base32 alphabet,
    // which has no 0, 2, l or v. The last 8 characters are a BLAKE2b digest of the key: checked.
    re: /(?<![A-Za-z0-9_])(?:nano|xrb)_[13][13-9a-km-uw-z]{59}(?![A-Za-z0-9])/g,
    validate: nanoChecksum,
    digits: true,
    confidence: SHAPED,
  },
  {
    id: "ETH_ADDRESS",
    type: "CRYPTO_ADDRESS",
    re: /(?<![A-Za-z0-9])0x[a-fA-F0-9]{40}(?![a-fA-F0-9])/g,
    digits: true,
    confidence: SHAPED,
  },
];
