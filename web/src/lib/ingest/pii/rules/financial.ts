import {
  aba,
  base58check,
  card,
  iban,
  ibanLength,
  maestroOnly,
  nanoChecksum,
} from "@/lib/ingest/pii/rules/checksums";
import {
  CHECKED,
  CONTEXT_ONLY,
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

/** A word that says the number after it is a card. */
const CARD_WORD =
  /(?<![\p{L}\p{N}])(?:card|cc|pan|visa|mastercard|amex|maestro|credit|debit|tarjeta|kreditkarte|karte|carte|cartão|cartao|carta|kart)(?![\p{L}\p{N}])/iu;

/** What stands just before the id of a record: `pixel_id: `, `"postId":"`, `order #`, a URL path. */
const ID_BEFORE =
  /(?:(?:\b|_)ids?|[a-z]Ids?|\b(?:pixel|order|invoice|ticket|tracking|ref|reference|post|page|campaign|adset|account|no|number|nr))\\?["']?\s*(?:[:=#]|is)?\s*\\?["'([]?$|[/_=#]$/i;

/**
 * A number in the groups a card is printed in is a card. Sixteen digits in a row are also the id
 * of an ad account, a pixel or a post, and one in thirty of those passes the card checks: a run
 * that is introduced as an id is left, unless a word before it says "card".
 */
function isCard(match: string, at: { text: string; index: number; strict: boolean }): boolean {
  if (!card(match)) return false;
  const before = at.text.slice(Math.max(0, at.index - 40), at.index);
  if (maestroOnly(match)) return CARD_WORD.test(before);
  if (at.strict || /\D/.test(match)) return true;
  return CARD_WORD.test(before) || !ID_BEFORE.test(before);
}

export const FINANCIAL_RULES: readonly PiiRule[] = [
  {
    id: "CREDIT_CARD",
    type: "CREDIT_CARD",
    // With dots only in the groups a card is printed in: a long decimal is not a card.
    re: /(?<![\w.-])(?:\d(?:[ -]?\d){12,18}|\d{4}\.\d{4}\.\d{4}\.\d{4}|\d{4}\.\d{6}\.\d{5})(?![\w-]|\.\d)/g,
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
