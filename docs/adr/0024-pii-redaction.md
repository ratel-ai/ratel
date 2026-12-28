# 24. PII Redaction: rules in the ingest path, before anything is stored

## Status

Accepted (RTL-965). Off by default: the `piiRedaction` flag (`FF_PII_REDACTION`), then a switch per
project.

## Context

Customers send raw telemetry: message text, tool arguments, tool results. Ratel stored it as it
arrived. The console showed it, and the data processors (the model vendors that judge, embed and
summarize) read it from the store.

The claim we want to make is one sentence: Ratel receives your raw data, and the console and every
data processor get redacted data only. That needs redaction on the server, inside Ratel's own
infrastructure, before the store. It cannot use a third party, because that party would be one more
processor of raw data.

Two more facts shaped the decision:

- A pattern finds what has a shape: emails, cards, IBANs, national numbers, keys. It does not find a
  name, an address, a city or a health term in a sentence. That needs a model (NER), which is slower
  and can be unreachable. No model is planned: the rules are the whole of the detection.
- Ingest has three ways in (the inline routes, the Postgres queue of ADR-0009, the Kafka consumer
  of ADR-0010) and three kinds of data (spans, logs, runtime events). A way that is missed stores
  raw text.

## Decision

**One pipeline, in the functions that all three ways share.**

```
collect ─► segments ─► detect (one detector after the other) ─► merge ─► mask ─► write back
```

`web/src/lib/ingest/pii/` holds it. Collecting, merging, masking and writing back do not know which
detector found a value. A detector reads text segments and answers character ranges
(`PiiDetector` in `types.ts`); it may answer with a promise. There is one detector, the rules,
which runs in the process.

**Where it runs.** In the store functions, not in the routes, so that every way in passes it:

| Data | Function | Point |
|---|---|---|
| Spans | `storeDecodedSpans` (`otlp/ingest-spans.ts`) | after `normalizeSemconvAliases`, before the first row is built |
| Logs | `storeLogExport` (`otlp/logs-export.ts`) | after `toOtelLogRows`, before the insert |
| Runtime events | `storeRuntimeEvents` (`trace-events/route-handler.ts`) | after `parseTraceEvents`, before the insert |

At the span point the log content is attached and the canonical keys exist. Redaction covers the
span name, every string under every attribute key (normalization adds keys and keeps the old ones),
span events, links and resource attributes. `otlp-raw/reprocess.ts` runs the same step when it
rebuilds rows from old raw bodies, and the health import (`ledger/imported-runs.ts`) passes it too.

**Rules.** A rule is a pattern, plus what makes a match believable: a check digit or a checksum, a
context word before the value, or the name of the field that holds it. Addresses, cities and
postal codes are found by field name only (`{"first_name": "…"}`); names by field name and after a
phrase that introduces one ("my name is", "me llamo", "ich heiße"). The id of a record
(`span_id`, `order_id`) is left alone.

**A field name that things share with people needs a record about a person.** `display_name` and
`full_name` are the name of an ad network or a repository as often as of a person, and a masked
value cannot be brought back. They count next to a field about a person or under a holder named
after one, as `name` does. A passport, an SSN or a driver license is such a field. An IBAN, a bank
account or a card is one for `full_name` only: a company has those too. An address is no proof on its own: an order holds the name of a product
next to where it goes. Under `billing`, `shipping` and `delivery` it is: the name is who pays or
receives. The cost: a person's name in a record that says nothing else about a
person stays readable, and a project that has such a field names it in a rule.

**A card in a row of digits needs something that says card, and a city needs a record about a
person or an address.** One week of real records held about 2,000 sixteen-digit ids of files and
images that pass the card check, most of them in lists of ids, and thousands of cities of projects.
A masked id is lost for good. The cost: a card typed as digits alone, with no word, date, code,
field or payment around it that says what it is, stays readable. A card printed in groups is masked as before.

**A value that a field gives away is masked in the whole request.** An address is found by the name
of its field only, so the same address in a sentence could be read next to its mask. The exact text
of a street with its number, a `full_name`, a phone or a postcode with letters is masked again in the
messages and the tool inputs and outputs of the same batch (`repeats.ts`). Not in the name of an
agent or a service, an id or a URL: one agent would have two names, by what else was in the batch. On one recorded lab run this and `ship_to` took hidden addresses from 20 to 62
of 155. Looking at the whole session would find more, and was rejected: a memory of values is a
store of personal data, and masking at the end of a session breaks the promise to mask before
storage. Short, common and uncertain values do not spread, because a wrong match would too: a
`customer_name` is a company as often as a person, and "Suite 200" is in many addresses. The cost:
such a name stays readable in a sentence. At one word at most 32 lengths are looked for, so that no
batch can make a long text slow.

**A project starts from one template** with every type on, and switches types off and on; it
stores only the switches. A mode that takes a digit-only ID on its check
digit alone, with no word that says what it is, is not offered: on real data it was right 0 of
46 times (the evaluation still measures it). A
value is masked as the name of its type and a code of the value (`[EMAIL_3f9a1c]`, the `hashed`
style). The first version stored the name alone (`[EMAIL]`, the `label` style), and two tool calls
about two people then had the same arguments: they could not be told apart, by a reader or by a
reading. The code is an HMAC under the key described below, cut to six characters. A credential, a
card (its number, expiry date and CVV), a birth date and a government ID get no code: who can send a
trace and read it could try values until a code matches, and a century has 36,500 birth dates. The pipeline also knows `label` and a `partial` style (`a***@e***.com`); there is
no style to choose, to keep the page simple: a save with another style is refused, and a stored one
is read as `hashed`, so that ingest masks as the page shows. The choice is one row in `pii_redaction_settings` (no row: off),
with a salt per project that never leaves the server. Ingest reads the choice once a minute. The
page is Settings > Privacy: the switch alone while redaction is off; once on, the categories (or
single types in a category's row, which opens in place), the project's own rules, and one preview that runs the same
rules in the browser, where each masked value fades between the text and its mask; the text
typed there is not sent.

**A project adds its own rules**: field names whose whole value is masked, words and phrases
masked as whole words, values that are never masked, and patterns (regular expressions). A rule's
label is its mask, with a code (`[POLICY_NUMBER_3f9a1c]`). Patterns run on RE2 (`re2js`, MIT, no dependencies, the
same engine in ingest and in the browser), whose time grows only with the length of the text: no
pattern a customer writes can stall ingest. `(a+)+$` on 50,000 characters takes 9 ms there, and
20 seconds on 29 characters in V8's engine. RE2 has no backreference and no lookahead; Save refuses
those, a pattern that does not compile, and one that matches empty text. A pattern costs what it
reads: one that starts with fixed text (`rtl_[0-9]{12}`) takes about 1 ms a megabyte, one that
starts with a class or `(?i)` about 60 to 120 ms. So a project has at most 10 patterns of 200
characters, and the editor says when a pattern does not start with fixed text. Each pattern runs
on its own: one alternation of 20 patterns was slower than the 20 (about 0.9 s a megabyte). The
editor takes one value per line and tells for each line whether it is a word or phrase, a field
name or a pattern (regex signs, a name with `_` or camelCase, else a word); the reader can change
it. A line that could be a field name or a word (`full name`, `mobile`) is not guessed: a wrong
guess leaves the values of the field readable, so the editor asks, and pasted JSON must say. A rule with mixed lines is stored as one rule per kind under its label, so the stored format
and ingest are unchanged. The editor tests a rule on pasted text before it is added. The rules are stored readable in the same row
(`custom_rules`), so that an admin sees and copies them as JSON. A finding of a project's rule
counts as `CUSTOM` in the batch log line, so that no label leaves the project.

**Session and end-user ids are hashed, not removed.** An email used as `user.id` becomes one long
token, the same on every row, so that grouping by user and by session still works. The token is
an HMAC of the value under a key made of the deployment's secret (`TRACE_SIGNALS_HASH_SALT`, as the
turn ledger) and the project's salt. A salted SHA-256 was rejected: the salt sits in the same
database as the traces, so a copy of it confirms any guessed email. A deployed environment without
the secret masks the id as its label, with no token: grouping is lost there, nothing is exposed.

**The raw copy is not kept.** `otlp_raw_exports` holds request bodies as sent. A request of a
project that redacts adds no row there (the rule that a located batch already follows).

**It fails closed, in two classes.**

- A detector fails on one value: the value becomes `[REDACTION_FAILED]`, the failure is reported,
  and the batch is stored. The original is never written. The trace keeps its tokens and its cost:
  a span's own number stays, unless its name says it is personal (`card_number`, `user.phone`).
- A detector cannot be reached (`PiiDetectorUnavailableError`), or the `piiRedaction` switch or
  the project's choice cannot be read (a failed read of the switch is not "off" at ingest): nothing of the batch is stored, and the answer tells the sender or the queue to try again.
  The rules run in the process, so today only an unreadable switch or choice stops a batch.

**What is recorded about redaction.** A count on each changed span (`ratel.pii.redacted`) and one
log line per batch with counts per type. No value, and no table of findings: a redelivered batch
gives the same rows.

**It is in the open-source core**, for every plan.

## Consequences

- **New data only.** Data stored before a project turned redaction on is not rewritten. A log
  stored before can still join a span that arrives after.
- **The queues hold original bytes for a while.** An `ingest_batches` row and a Kafka envelope are
  the request as sent, inside Ratel's infrastructure, until a worker stores them (a failed batch
  stays for its retention). The console and the processors never read them. The claim is about the
  store, the console and the processors; it is not "raw data never touches a disk".
- **An id can be a hash of original content.** A log row's id is a hash over its attributes as
  sent, so that a redelivery is the same row. It is one-way and is not shown.
- **Catalog definitions in log rows are not redacted.** They describe tools, not conversations.
- **What rules do not find stays readable**: a name, an address, a city or a health term in free
  text, and a digit-only national number with no word next to it. The page says so.
- **The numbers are a floor, not a promise.** `pnpm pii:eval` scores the rules on a made-up labelled
  corpus (`__fixtures__/corpus/`), and `evaluate.test.ts` fails when a number falls below
  `baseline.json`. The corpus is written by the people who write the rules. A private mode reads
  real records and reports counts, field names and shapes, never a value.
- **Cost at ingest.** The rules run at a few megabytes per second on one core and give the process
  back between chunks. A batch waits for them before it is stored.
