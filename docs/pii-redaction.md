# PII Redaction

Ratel can mask personal data and credentials in the telemetry a project sends, before anything is stored. The console, the exports and every data processor then read the masked text only. The decision record is [ADR-0014](adr/0014-pii-redaction.md).

## Turn it on

1. Make the feature available to the deployment: set `FF_PII_REDACTION=1` (or `flags.piiRedaction` in the config file).
2. Open the project, then Settings > Privacy. Only an organization admin can change this page.
3. Choose a preset, a mask style, and switch single types on or off. The preview shows your own text before and after.
4. Switch on "Redact personal data before it is stored", then Save.

Ingest reads the choice within one minute. It applies to the traces, logs and runtime events that arrive from then on. Data that is already stored stays as it is.

## What it identifies

| Preset | Holds |
|---|---|
| Relaxed | Secrets and keys, payment data, government IDs |
| Default | Relaxed, and who the person is: emails, phones, names, addresses, postal codes, birth dates |
| Strict | Everything: IP addresses, coordinates, cities, devices, crypto wallets. An ID number counts on its check digit alone |

The page lists every type with an example. Types that have a shape (an email, a card, an IBAN, a national number, a key) are found anywhere in text. A number with no shape of its own (a CVV, a birth date, a national phone number) counts when a word before it says what it is.

Names, street addresses, cities and postal codes are found in structured fields only, for example `{"first_name": "Ana"}`. They are not detected in free text yet. A name in a sentence stays readable.

The id of a record (`span_id`, `order_id`) is left alone.

## How masked data looks

| Style | Email | Card |
|---|---|---|
| Label | `[EMAIL]` | `[CARD]` |
| Partial | `a***@e***.com` | `**** **** **** 1111` |
| Hashed label | `[EMAIL_3f9a1c]` | `[CARD_b20e77]` |

With Hashed label, the same value gives the same token in one project, so you can follow one person through a trace without reading who it is. A secret or a key is always a label.

A session id or an end-user id that holds personal data (an email as `user.id`) becomes one long token. Grouping by user and by session still works.

## What is stored

- The masked text, in every table.
- A count on each changed span: `ratel.pii.redacted`.
- One log line per batch with counts per type. No value.

The raw request body is not kept for a project that redacts.

A value that could not be checked is stored as `[REDACTION_FAILED]`. The original is never written.

## Limits

- It covers new data only.
- The ingest queue holds a request as sent, inside Ratel's own infrastructure, until a worker stores it.
- Names, addresses and health terms in free text need a model. That is the next phase.

## Measure the rules

```bash
pnpm --filter @ratel/platform pii:eval
pnpm --filter @ratel/platform pii:eval --strict --misses
```

The first command prints precision, recall and F1 per type on the labelled corpus in `web/src/lib/ingest/pii/__fixtures__/corpus/`. Every value there is made up. A test fails when a number falls below `__fixtures__/baseline.json`.

To see what the rules do on your own records, without labels:

```bash
pnpm --filter @ratel/platform pii:eval --data /path/to/records --out /path/outside/the/repository
```

It reads `*.jsonl` files and writes counts per type, per rule and per field name, and the shape of each value (letters as `a`, digits as `9`). It never writes a value.
