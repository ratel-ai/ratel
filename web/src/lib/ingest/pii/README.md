# `lib/ingest/pii/`

PII Redaction ([ADR-0024](../../../../../docs/adr/0024-pii-redaction.md)): finds personal data and
credentials in telemetry text and masks them before anything is stored. The pipeline, the rules
and the settings view are pure and safe for the browser (no `server-only`, no database), so the
settings preview runs the same rules that ingest runs. `schema.ts`, `store.ts` and `ingest.ts` are
the server side.

## The pipeline

```
collect ─► segments ─► detect (one detector after the other) ─► merge ─► mask ─► write back
```

| Step | File | What it does |
|---|---|---|
| collect | `collect.ts` | Walks a value (text, an attribute map, any JSON value) and gives text segments with the field name and the object each one sits in. Text that is JSON is opened, up to four levels of JSON in JSON. An object or array nested more than 64 levels deep (`MAX_NESTING`) is not walked: it becomes `[REDACTION_FAILED]` and counts as failed, so a deep document cannot overflow the stack and fail the batch on every delivery. The name of a field of an object is a segment too when it could hold a value (`{"ana@example.com": 1}`): only a rule whose match has a shape reads it, and what it finds becomes a long hashed token in every style, so two names stay two names; two names that become the same mask (no secret: `[EMAIL]`) are `[EMAIL]` and `[EMAIL]#2`, in an object and in JSON text. A span's own attribute names are not read. |
| detect | `detect-rules.ts` | The rule detector. A detector reads segments and answers character ranges (`PiiDetector` in `types.ts`). It may answer with a promise. The rules are the only detector; no model is planned. |
| read | `readable.ts` | What the rules read: a JSON escape is the character it stands for (`ana\u0040example.com`, kept when JSON follows prose and is not opened), and a full-width character is its plain form (`４１１１`). Each character of the view maps back to its raw range, so the mask covers the raw characters. Plain ASCII with no escape is read as it is. |
| repeat | `repeats.ts` | A street with its number, a `full_name`, a phone or a postcode that a field gives away is masked wherever the same exact text stands in the messages and the tool inputs and outputs of the batch (`isContent`), with the same code. One batch only: nothing is remembered. A value that is short, common or decided by a word near it does not spread. |
| merge | `merge.ts` | One finding per character range: a rule before another detector, then the longer one, then the higher confidence. A finding that loses a part of its range keeps the rest, masked as its label in every style. |
| mask | `mask.ts` | Writes the mask: `label` (`[EMAIL]`), `partial` (`a***@e***.com`) or `hashed` (`[EMAIL_3f9a1c]`, the same token for the same value in a project). A credential, a card, a birth date and a government ID are a label there too (`hasToken`). A project masks with `hashed` only (`PROJECT_MASK_STYLE`). |
| write back | `redact.ts` | `redactCollected` (async, pauses between chunks), `redactCollectedSync`, `redactText`, and `previewRedaction` for the settings page. In JSON only the changed values are replaced, so the document stays valid and every other byte stays as it was. |

`catalogue.ts` is the list of PII types (group, label, placeholder, example, how the rules find
it). `presets.ts` turns a project's choice (the one template, `standard`, with every type on, plus
the switches that differ) into a `PiiPolicy`. `hash.ts` is SHA-256 and HMAC-SHA-256 in plain
TypeScript, because the browser has no synchronous digest.

A hashed token is an HMAC of the value, keyed by `piiHashKey`: the deployment's secret
(`TRACE_SIGNALS_HASH_SALT`, the secret the turn ledger hashes with) bound to the project's salt. The
salt is in the database and the secret is not, so a copy of the database cannot confirm a guessed
email against a token. `piiHashSecret` falls back to a public value only in a local environment; a
deployed one without the secret makes no token, and each value is its label (`[EMAIL]`). Changing
the secret changes every token from then on, so grouping by user starts again. The preview hashes
with a fixed public key: its tokens have the form of the stored ones, not their characters.

## Rules (`rules/`)

A rule is a pattern, plus what makes a match believable:

- **A check** (`checksums.ts`): Luhn and the card network for a card (in a row of digits it
  also needs a word, an expiry date, a security code, a field that says card or a payment around
  its `number`), mod 97 and the country length
  for an IBAN, the check digit of each national number, base 58 for a Bitcoin address.
- **Context words**: a value with no shape of its own (a CVV, a birth date, a national phone
  number) counts only when a word just before it says what it is. A digit-only national number
  with a valid check digit needs its word. (`PiiPolicy.strict` drops that need; the page does not
  offer it, and `pii:eval --strict` measures it.)
- **Field names** (`field-names.ts`): `{"first_name": "Ana"}` is a name whatever it looks like.
  Addresses, cities and postal codes are found this way only. `name` alone counts next to a
  field about a person (an email, a phone, a passport) and not under a place or a company; an IBAN
  or a card counts for `full_name` only (`isPersonsNumber`). `display_name` and `full_name` are read
  the same way (`SHARED_NAMES`), and also count under a holder named after a person (`user`), also in
  JSON inside other text (`objectsInText`). `mobile` needs a value that looks like a phone number.
  `city` needs a record about a person or an address (`isPersonalCity`).
- **Phrases that introduce a name** (`names.ts`): "my name is Ana Rios", "me llamo", "mi chiamo",
  "meu nome é", "ich heiße", "je m'appelle" and the like, followed by one to three capitalized
  words. Only phrases that introduce nothing but a name: "I am", "soy" and "je suis" are left.

`contact.ts`, `financial.ts`, `names.ts`, `national-ids.ts`, `network.ts` and `vendor-keys.ts` hold the rules;
`index.ts` is the list.

A value that is a number (a span attribute, or a number in JSON) is read with its field name. It
is masked when the name says what it is (`user.phone`, `phone` in a tool result, a field the
project named) or when a check digit does (a card under a card's name, not under the id of a
record). Every other number stays a number: a count, a duration, a price. When a detector fails,
a span's own number under a name that says nothing personal stays too, so the trace keeps its
tokens and its cost.

What the rules leave on purpose: the id of a record (`span_id`, a number
introduced as `pixel_id:`, a value under `uid`), a host under `address`, a version in a user agent,
a login in a URL, a date and a time after a word about phones, a page of results
(`next_page_token`, `cursor`), and a `cid` (it is not read as a card code).

Rules do not find a name without such a phrase, nor an address, a city or a health term in free
text. That needs a model, which plugs in as a second detector.

## A project's own rules (`custom-rules.ts`)

A project adds rules of four kinds. Three are plain lists; the fourth holds patterns on RE2
(`re2js`), whose time grows only with the length of the text, so that no rule can stall ingest:

- `fields`: the whole value of a field with one of these names, in any spelling (`policy_number`
  is also `policyNumber` and `claim.policy_number`); `*_policy_id` matches the end of a name. Also
  `"policy_number": "…"` in text that is not JSON as a whole.
- `terms`: words and phrases, as whole words, in any case; `Project Falcon` is also
  `PROJECT-FALCON`.
- `allow`: values that stay readable even when a built-in rule finds them.
- `patterns`: what these regular expressions match, in text, in JSON values and in numbers.
  `patternProblem` refuses one that does not compile on RE2 (backreferences, lookaheads) or that
  matches empty text. Each pattern is one pass over a text, at most `CUSTOM_LIMITS.patternMatches`
  matches; one that starts with fixed text costs about 1 ms a megabyte, one that starts with a
  class about 0.1 s. Hence 10 patterns of 200 characters at most.

The label of a rule is its mask (`[POLICY_NUMBER]`, or `[POLICY_NUMBER_3f9a1c]` in the hashed
style). A finding of a project's rule has the type `CUSTOM` and its `label`; batch counts sum them
under `CUSTOM`, so that no label leaves the project. `checkCustomRules` checks what the page sends
(limits in `CUSTOM_LIMITS`: 50 rules, 500 values, 100 characters a value, 64 KB in all; a label is
capital letters, digits and `_`; a built-in type's label such as `API_KEY` may be reused, since the finding still counts as `CUSTOM`, and only `CUSTOM` and `REDACTION_FAILED` are reserved: `labelProblem`); `readCustomRules` reads a stored list
and drops a rule that no longer passes. `compileCustomRules` makes lookups of them, and compiles the patterns, for
`PiiPolicy.custom`; `detect-rules.ts` adds their findings, and `redact.ts` drops a finding whose
value is allowed before the merge.

## A project's choice

| File | What it does |
|---|---|
| `settings.ts` | `PiiSettings` (on or off, the template, the switches that differ from it, mask style, the project's own rules), `parsePiiSettings` for what the page sends, `settingsOfRow` for a stored row. |
| `schema.ts`, `store.ts` | `pii_redaction_settings`, one row per project (migration `0127`); no row means off. The row holds the project's salt, made once and never sent to the browser, and its own rules as readable JSON (`custom_rules`). |
| `actions.ts` | `changePiiSettings`: an organization admin, outside a support session, where the `piiRedaction` flag is on. |
| `settings-view.ts` | What Settings > Privacy says and shows: the copy (a promise about customers' data, read by a test), the page state (`pageStateOf`, `settingsOfPage`: one template, where a whole category switches at once (`withGroup`) or one type in the category's open row (`withType`), and `resetTemplate` turns every type on again), the sample text, each type's example before and after, and the preview (`previewOf`: parts that carry the original and the mask, so that the page fades between them). The page shows the one style of a project (`pageSettings`), with codes made from a public key (`PII_CODE_NOTE`). Your rules: what a line can be, with how Ratel tells it and an example (`VALUE_KINDS`, `NEVER_MASK`, `RULES_PLAIN`), the kind of each line (`kindOfValue`, `patternIn`, `draftLines`, `withLineKind`), the question about a line that could be a field name or a word (`couldBeField`, `askLine`, `LINE_ANSWERS`: no rule is made before the answer), a hint for a pattern that does not start with fixed text (`patternSpeedHint`), the rows of the list, one per label (`ruleRows`, `draftOfRow`; a rule of mixed lines is one stored rule per kind under its label), the editor's test of a draft rule on pasted text (`testRule`), the editor's draft (`RuleDraft`, `withRule`, `withoutRule`), a line per rule (`ruleSummary`) the editor's line table (`withLines`: a paste adds one value per line, `withLineValue`, `withoutLine`), and the list as JSON both ways (`rulesJson`, `rulesOfJson`: an entry per rule as the editor shows it, a label and its values read as Add rule reads them, `read_as` for a value read another way, `never_mask` for a never-mask rule; an entry with `kind` is the stored form and still reads), with each value as Ratel reads it (`rulesReadout`). |

## In ingest

`telemetry.ts` knows the shapes: `redactSpans` (the span name, every attribute, span events, links,
resource attributes), `redactLogRows` and `redactRuntimeEvents`. A session or end-user id with
personal data in it becomes one long hashed token in every style, so that grouping still works. The
project's own session keys (ADR-0026) are session ids too: `redactSpans` gets them as `sessionKeys`.
A changed span gets the count `ratel.pii.redacted`.

`ingest.ts` is what the store functions are given as `redaction`: `createPiiIngest` reads a
project's choice (kept for a minute), runs the pipeline and writes one log line per batch with
counts per type. It is called in `storeDecodedSpans`, `storeLogExport` and `storeRuntimeEvents`,
which the inline routes, the queue's worker and the Kafka consumer all use, and in the reprocess of
raw bodies. A project that redacts keeps no raw copy of its requests.
The credential rules also run for a project that does not redact, on the words of an error only: the
status message of a span and the type, message and stack trace of its `exception` events
(`otlp-raw/redact.ts`, `redactErrorText`). A project's own rules and `allow` list do not count there.
`redaction.integration.test.ts` sends personal data through each way and searches every table for
it.

## Failure

A detector that fails on a value gives `[REDACTION_FAILED]` for that value: the original is never
written. A detector that cannot be reached throws `PiiDetectorUnavailableError`, which stops the
batch so that it can be tried again: nothing of it is stored, the route answers 500 and the queue
delivers it again. A choice that cannot be read does the same.

An object or array nested past `MAX_NESTING` (64) is also replaced whole with
`[REDACTION_FAILED]`. Without the limit it would overflow the stack, and the batch would fail on
every delivery.

## Measuring the rules

`evaluate.ts` scores the rules on labelled text. The corpus is in `__fixtures__/corpus/`, one
sample per line:

```json
{"id":"hard-016","shape":"user_message","lang":"en","text":"tel:{{PHONE|+14155552671}}"}
```

`{{TYPE|value}}` marks a value. `{{TYPE~|value}}` marks a value that rules cannot find (a name in
a sentence): it is counted apart and is not a miss. `¦` is a joint inside a made-up key, dropped
when the file is read, so that no scanner reads the fixture as a leaked credential.

The generated part of the corpus builds its ids with the same check-digit functions the rules
use, so it cannot show that a check is wrong. `rules.test.ts` pins each check in
`rules/checksums.ts` to published values (test cards, IBAN registry examples, the samples in
national id documentation), each also with its check character changed.

- `generated.jsonl`: 2,550 samples from `scripts/pii-corpus.mts` (a fixed seed; run
  `pnpm pii:corpus` after a change to the generator). Every value is made up. Six languages, the
  shapes that real telemetry has (a message around JSON, a tool result as JSON in JSON, a prompt
  cut at 1,000 characters), text with nothing personal in it, and every kind of number at least
  30 times, with and without the words that say what it is.
- `hard-cases.jsonl`: handwritten cases. A label there says what is true, not what the rules do.
  Add a line when a rule is found wrong.

`pnpm pii:eval` prints precision, recall and F1 per type, by language and by shape, the share of
value characters left readable, and whether every JSON document is still valid. `--misses` lists
what was not found, `--strict` measures strict mode (an ID on its check digit alone; not on the page), `--write-baseline` stores the numbers in
`__fixtures__/baseline.json`. `evaluate.test.ts` fails when a number falls below that file.

The numbers today, every type on: precision 100.0%, recall 99.0%, no false match outside Strict;
precision 99.0%, recall 99.9% in Strict. What the rules miss outside Strict is by design: a digit-only number
with no word next to it. The corpus is written by the people who write the rules, so these numbers
are a floor against regressions, not a promise about real data.

For real data there is a private mode: `pnpm pii:eval --data <folder> --out <folder>` reads
`*.jsonl` records and writes `report.json` and `report.txt`. There are no labels, so it reports
what was found (per type, per rule, per field name, and the shape of each value with letters as
`a` and digits as `9`) and what still looks personal after redaction. It never writes a value, and
it refuses an `--out` inside this repository or inside `--data`.
