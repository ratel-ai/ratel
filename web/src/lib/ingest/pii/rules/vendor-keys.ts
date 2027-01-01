import { fieldName, PAGING_NAME } from "@/lib/ingest/pii/rules/field-names";
import { CONTEXT_ONLY, type PiiRule, SHAPED, secondGroup } from "@/lib/ingest/pii/rules/rule";

/**
 * Keys, tokens and passwords. Most providers give their keys a fixed prefix, so a key is found by
 * its shape wherever it stands. The prefixes come from the providers' own documents and from the
 * gitleaks default rules.
 */

/**
 * Words (`required`, `Changeme`, `verification_in_progress`) are not read as a credential when
 * unquoted: a credential has a digit, a symbol, or cases mixed inside a word.
 */
function looksRandom(value: string): boolean {
  if (/\d/.test(value) || /[^A-Za-z_.-]/.test(value)) return true;
  return /[a-z][A-Z]|[A-Z]{2}[a-z]/.test(value);
}

/** What follows `password=` or `"api_key": "…"`: the value in quotes, or up to the next space. */
function assignedValue(match: RegExpMatchArray): readonly [number, number] | null {
  const prefix = match[1] ?? "";
  // `next_page_token=…`: a page of results.
  if (PAGING_NAME.test(fieldName(prefix.replace(/\\?["']?\s*[:=]\s*$/, "")))) return null;
  const quoted = match[2] ?? match[3];
  const value = quoted ?? match[4];
  if (value === undefined) return null;
  if (quoted === undefined && !looksRandom(value)) return null;
  const start = match[0].indexOf(value, prefix.length);
  return start < 0 ? null : [start, start + value.length];
}

function schemeValue(match: RegExpMatchArray): readonly [number, number] | null {
  const range = secondGroup(match);
  if (!range) return null;
  return looksRandom(match[0].slice(range[0], range[1])) ? range : null;
}

const key = (id: string, re: RegExp): PiiRule => ({
  id,
  type: "API_KEY",
  re,
  confidence: SHAPED,
});

export const VENDOR_KEY_RULES: readonly PiiRule[] = [
  key(
    "AWS_ACCESS_KEY_ID",
    /(?<![A-Z0-9])(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}(?![A-Z0-9])/g,
  ),
  {
    // Forty characters of base64 have no prefix: they count only next to the words.
    id: "AWS_SECRET_ACCESS_KEY",
    type: "API_KEY",
    re: /(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+]*\d)(?=[A-Za-z0-9/+]*[a-z])(?=[A-Za-z0-9/+]*[A-Z])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g,
    context: ["aws", "secret*"],
    needs: "always",
    confidence: CONTEXT_ONLY,
  },
  key("GCP_API_KEY", /(?<![\w-])AIza[\w-]{35}(?![\w-])/g),
  key("GCP_OAUTH", /(?<![\w-])(?:GOCSPX-[\w-]{28}|ya29\.[\w-]{30,})(?![\w-])/g),
  key(
    "PAYMENTS_KEY",
    /(?<![\w-])(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{10,99}(?![\w-])|(?<![\w-])whsec_[A-Za-z0-9]{24,}(?![\w-])/g,
  ),
  key(
    "OPENAI",
    /(?<![\w-])sk-(?:(?:proj|svcacct|admin)-[\w-]{20,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})(?![\w-])/g,
  ),
  key("ANTHROPIC", /(?<![\w-])sk-ant-[\w-]{20,}(?![\w-])/g),
  key("GITHUB", /(?<![\w-])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_\w{60,})(?![\w-])/g),
  key("GITLAB", /(?<![\w-])gl(?:pat|dt|rt|soat|cbt|ptt|ft|imt|agent)-[\w-]{20,}(?![\w-])/g),
  key(
    "SLACK",
    /(?<![\w-])xox[abeoprs]-[A-Za-z0-9-]{10,}(?![\w-])|https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/]{30,}/g,
  ),
  key("SENDGRID", /(?<![\w-])SG\.[\w-]{22}\.[\w-]{43}(?![\w-])/g),
  key("TWILIO", /(?<![A-Za-z0-9])(?:SK|AC)[0-9a-f]{32}(?![A-Za-z0-9])/g),
  key("NPM", /(?<![\w-])npm_[A-Za-z0-9]{36}(?![\w-])/g),
  key("PYPI", /(?<![\w-])pypi-AgEIcHlwaS5vcmc[\w-]{50,}(?![\w-])/g),
  key("HUGGINGFACE", /(?<![\w-])hf_[A-Za-z0-9]{30,}(?![\w-])/g),
  key(
    "AI_PROVIDERS",
    /(?<![\w-])(?:gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{60,}|pplx-[A-Za-z0-9]{40,}|r8_[A-Za-z0-9]{30,}|sk-or-v1-[a-f0-9]{64}|tvly-[\w-]{20,}|fc-[a-f0-9]{32}|pcsk_\w{40,}|lsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}|(?:sk|pk)-lf-[0-9a-f-]{36})(?![\w-])/g,
  ),
  key(
    "SAAS",
    /(?<![\w-])(?:ntn_[A-Za-z0-9]{40,}|secret_[A-Za-z0-9]{43}|lin_api_[A-Za-z0-9]{40}|figd_[\w-]{40,}|ATATT3[\w=-]{100,}|sntry[su]_[\w=+/-]{40,}|sbp_[a-f0-9]{40}|sb_secret_[\w-]{20,}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}|do[opr]_v1_[a-f0-9]{64}|dapi[a-f0-9]{32}(?:-\d)?|hv[sb]\.[\w-]{24,}|PMAK-[a-f0-9]{24}-[a-f0-9]{34}|pat[A-Za-z0-9]{14}\.[a-f0-9]{64}|re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}|phx_[A-Za-z0-9]{40,}|dp\.(?:pt|st|ct|sa)\.[A-Za-z0-9]{40,}|rtl_[\w-]{20,})(?![\w-])/g,
  ),
  key(
    "MORE_PREFIXES",
    /(?<![\w-])(?:ABSK[A-Za-z0-9+/]{109,269}={0,2}|bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t[\w+/=-]*|xapp-\d-[A-Z0-9]+-\d+-[a-z0-9]+|glc_[A-Za-z0-9+/]{32,400}={0,3}|glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}|HRKU-AA[\w-]{58}|sha256~[\w-]{43}|ops_eyJ[A-Za-z0-9+/]{250,}={0,3}|AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}|fo1_[\w-]{43}|fm[12][ar]?_[A-Za-z0-9+/]{100,}={0,3}|pscale_(?:tkn|pw|oauth)_[\w=.-]{32,64}|pul-[a-f0-9]{40}|rdme_[a-z0-9]{70}|rubygems_[a-f0-9]{48}|sgp_(?:[a-fA-F0-9]{16}_)?[a-fA-F0-9]{40}|(?:EAAA|sq0atp-)[\w-]{22,60}|sq0csp-[\w-]{43}|[A-Za-z0-9_~.]{3}\dQ~[A-Za-z0-9_~.-]{31,34})(?![\w-])/g,
  ),
  key("TELEGRAM_BOT", /(?<![\w:-])\d{8,10}:AA[\w-]{33}(?![\w-])/g),
  {
    id: "JWT",
    type: "AUTH_TOKEN",
    re: /(?<![\w-])eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}(?![\w-])/g,
    confidence: SHAPED,
  },
  {
    id: "BEARER",
    type: "AUTH_TOKEN",
    re: /(\b(?:Bearer|Basic|Token)\s+)([A-Za-z0-9._~+/-]{20,}={0,2})/g,
    range: schemeValue,
    confidence: SHAPED,
  },
  {
    id: "PRIVATE_KEY",
    type: "PRIVATE_KEY",
    // The body stops at the next header: many headers with no end are read once.
    re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:(?!-----BEGIN )[\s\S]){20,8000}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
    confidence: SHAPED,
  },
  {
    id: "URL_CREDENTIALS",
    type: "SECRET",
    re: /(\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/?#:@]{1,64}:)([^\s/?#@]{1,128})(?=@[^\s/?#]+)/gi,
    range: secondGroup,
    confidence: SHAPED,
  },
  {
    // "The password is hunter2!": said in a sentence, with no sign. The value must hold a digit
    // or a symbol, so "the password is incorrect" stays.
    id: "PASSWORD_PHRASE",
    type: "SECRET",
    re: /(\b(?:password|passwd|passcode|pwd|contraseña|contrasena|clave|passwort|kennwort|mot de passe|senha|şifre|parola)\s+(?:is|was|es|ist|est|é|è|:)\s*["'“]?)([^\s"'”,;]{6,64}?)(?=\.?(?:\s|$)|["'”,;])/giu,
    range: schemeValue,
    confidence: SHAPED,
  },
  {
    // A value after a name that says it is a credential. A placeholder is not a value, but only
    // when it is the whole value: `[A]hunter2hunter2` is a value that starts like one.
    id: "ASSIGNMENT",
    type: "SECRET",
    re: /(\b[\w.-]{0,40}(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|private[_-]?key|passwd|password|token|credentials?)\\?["']?\s*[:=]\s*)(?:\\?"((?!\[[A-Z_]+(?:_[0-9a-f]+)?\]\\?")[^"\\\n]{8,200})\\?"|'((?!\[[A-Z_]+(?:_[0-9a-f]+)?\]')[^'\n]{8,200})'|((?!\[[A-Z_]+(?:_[0-9a-f]+)?\](?:[\s"',;&\\]|$))[^\s"',;&\\]{8,200}))/gi,
    range: assignedValue,
    confidence: SHAPED,
  },
];
