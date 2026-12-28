# PII Redaction

Ratel can mask personal data and credentials in the telemetry a project sends, before anything is stored. The console, the exports and every data processor then read the masked text only. The decision record is [ADR-0024](adr/0024-pii-redaction.md).

## Turn it on

1. Make the feature available to the deployment: set `FF_PII_REDACTION=1` (or `flags.piiRedaction` in the config file). In the open-source edition, `RATEL_EXPERIMENTAL_FEATURES=1` makes it available too, with the other experimental features.
2. On a server, set `TRACE_SIGNALS_HASH_SALT` (`openssl rand -hex 32`; the one-command installer sets it). It is the key of the hashed tokens (see [How masked data looks](#how-masked-data-looks)). Without it, Docker Compose runs as `APP_ENV=development` and uses the public development value, so anyone with a copy of the database could recompute a token from a guessed email. With `APP_ENV=production` and no secret, no token is made: each value becomes its label alone (`[EMAIL]`), so two emails look the same, and grouping by user stops working.
3. Open the project, then Settings > Privacy. Only an organization admin can change this page.
4. Switch on "Redact personal data before it is stored". The rest of the page shows only when the switch is on.
5. Change the template as you like: every type starts on. Switch a category off or on. Open a category's row (it slides open) to see its types, each with an example, and switch them one by one. "Reset to template" turns every type on again.
6. Check the preview, then Save. In the preview, each masked value has a soft orange haze and fades softly between your text and what is stored. "Edit text" lets you type or paste your own text.

Ingest reads the choice within one minute. It applies to the traces, logs and runtime events that arrive from then on. Data that is already stored stays as it is.

## What it identifies

There is one template. It holds every type in seven categories: contact (emails, phones), personal fields (names, addresses, postal codes, cities, birth dates), financial, government IDs, secrets and keys, network and location, and devices and vehicles. A project with no choice saved starts with every type on.

The page lists every type with an example. Types that have a shape (an email, a card, an IBAN, a national number, a key) are found anywhere in text. A number with no shape of its own (a CVV, a birth date, a national phone number) counts when a word before it says what it is.

A card number in groups (`4111 1111 1111 1111`) is always masked. In one run of digits it needs something that says "card": a word before it ("my card") or after it ("is my card number"), an expiry date or a security code after it, its field (`card_number`, `{"card": {"number": …}}`), a `number` in a payment (`{"payment": {"number": …}}`, `billing`), or a `number` next to a `cardholder_name`. The ids of images, files and ads look the same, and stay. So a card typed as digits only, with nothing else that says what it is, stays readable.

Street addresses, cities and postal codes are found in structured fields only, for example `{"postal_code": "28013"}`. Names are found in structured fields (`{"first_name": "Ana"}`) and after a phrase that introduces one, in six languages: "my name is Ana Rios", "me llamo", "mi chiamo", "meu nome é", "ich heiße", "je m'appelle". A name in any other sentence ("I am Ana Rios", "Ana wants a refund") stays readable.

Some field names are used for things as often as for people. Ratel reads them with the record around them:

- `name`, `display_name` and `full_name` are a person's name only when the record is about a person: it also has an email, a phone, a birth date, a first or last name, or a passport, SSN or driver license. For `full_name`, an IBAN, a bank account or a card is enough too: next to `name` these often belong to a company. An address counts only inside the object of a person or of an address (`customer`, `ship_to`) or of who pays or receives (`billing`, `shipping`, `delivery`): an order has the name of what was bought next to where it goes. For `display_name` and `full_name`, a holder named after a person (`user`, `customer`, `owner_full_name`) is enough too. So `{"display_name": "TikTok Ads"}` and `{"full_name": "acme/shop"}` stay. `{"display_name": "Ana Rios"}` with nothing else about a person stays too: add a rule for the field if yours holds people.
- `city` counts only in a record about a person or an address: next to an email, a phone, a first or last name, an address, a postal code or an IP address, inside `customer` or `billing_address`, or as `customer_city`. The city of a project or an event stays, and so does a number.
- `mobile` is a phone number only when its value looks like one. A count of mobile traffic (`{"mobile": 125000}`) stays.
- `ship_to`, `deliver_to`, `bill_to` and the like are an address when the value has a number and more than one word. A customer id (`CUST-1042`) under any address field stays.
- A paging token (`nextToken`, `next_page_token`, `cursor`) is not a credential, and stays. `previous_token` is masked: it can be an old credential.

When a field gives away a street with its number, a `full_name`, a phone number or a postcode with letters, the same text is masked again in the messages and in the tool inputs and outputs of the same request, with the same code. Names of agents and services, IDs and URLs stay as they are. So "I moved to 3 Elm Road, York" is masked when a tool call in that request has `{"address": "3 Elm Road, York"}`. A text that arrives in another request stays readable: Ratel does not remember values, because that memory would hold the data you want to keep out. Cities, single names, dates and keys do not spread like this. Nor does what is a company or a place as often: a `customer_name`, a `display_name`, "Suite 200" or "Warehouse 3" is masked in its own field only.

The id of a record (`span_id`, `order_id`) is left alone.

## Your own rules

Under "Your rules" on the Privacy page, an admin adds a rule: a label, and the values to mask under it, one per line. A line can be any of these, and one rule can mix them:

| A line can be | What it does | How Ratel tells | Example |
|---|---|---|---|
| A word or phrase | Masks it wherever it is, as whole words, in any case. | Any line that is not one of the two below. Ratel asks about a line that could also be a field name. | `Project Falcon` |
| A field name | Masks the whole value of a field with this name. Any spelling counts: `policy_number` is also `policyNumber`. `*_policy_id` matches the end of a name. | One name with `_` or `.` between its words, in camelCase, or with a leading `*`. | `policy_number` |
| A pattern (regex) | Masks what it matches (RE2 syntax). Case-sensitive; start with `(?i)` to ignore case. No backreferences or lookaheads. | Regex signs: `[0-9]`, `\d`, `.*`, `{12}`, `^` or `$`. | `rtl_[0-9]{12}` |

A line like `full name`, `mobile` or `city` could be a field name or a word. Ratel does not guess: the row asks which one it is, and the rule is not added before you answer. As a field name, it hides the whole value of each field with that name, whatever the value is and whatever the built-in types would do. As a word, it hides only the word itself.

The editor is one table, "How Ratel reads each line". Type a value in its last row and press Enter or "Add value"; paste several lines to add one row each. Each row shows how Ratel reads the value, and you can change it there. Change a value in place, or remove it. A value is read once it is in the table, not while you type. "Add rule" also takes a value still in the last row, and stays open when a line has a problem. A rule can also be "Never mask": exact values that stay readable, even when Ratel finds them (`support@acme.example`).

The label of a rule is what a value becomes: a rule labelled `ACCOUNT_ID` stores `[ACCOUNT_ID_3f9a1c]` (see [How masked data looks](#how-masked-data-looks)). A label may be a built-in one, like `API_KEY`, to mask your own keys the way Ratel masks the ones it finds. A pattern runs in time that grows only with the length of the text, so no pattern can stall ingest. A pattern that starts with fixed text, like `rtl_`, runs many times faster than one that starts with a class like `[A-Z]`; the editor says so. The rule editor has a test box: paste a text, and it shows what the rule masks, in your browser. The limits are 50 rules, 500 values per rule, 100 characters per value, and 10 patterns of 200 characters per project.

"How does it work?" opens the table above, with the limits.

"Edit as JSON" shows the rules as JSON, to copy them to another project or to paste a list. An entry is a rule as the editor shows it: a label and its values, with no kind to write. Ratel reads each value as Add rule does. To read a value another way, name it in `read_as` (`word`, `field` or `pattern`). A value that could be a field name or a word needs it. A never-mask rule is a `never_mask` list. "Check rules" lists how Ratel reads each value; Apply also checks them.

```json
{
  "rules": [
    { "label": "POLICY_NUMBER", "values": ["policy_number", "*_policy_id", "PN-[0-9]{5}"] },
    { "label": "PROJECT", "values": ["Project Falcon"] },
    { "label": "HIDDEN", "values": ["full name"], "read_as": { "full name": "field" } },
    { "label": "TICKET", "values": ["k-77"], "read_as": { "k-77": "pattern" } },
    { "never_mask": ["support@acme.example"] }
  ]
}
```

An older copy, where each entry has a `kind` (`terms`, `fields`, `patterns` or `allow`), still pastes.

Your rules apply on top of the types you chose, and the preview runs them. Save stores them with the rest of the page.

## How masked data looks

A value becomes the name of its type and a short code, in brackets: an email is stored as `[EMAIL_3f9a1c]`. The same value gets the same code everywhere in the project, and another value almost always gets another code (among 10,000 emails, a few pairs share one). So you can see that two tool calls were about two people, without seeing who they are. The code is made with the deployment's secret, so nobody can compute it from a guessed value without that secret. The text around the value stays as it was, and JSON stays valid.

A key, a password, a card number, its expiry date and CVV, a birth date and a government ID get no code: an API key is stored as `[API_KEY]`, a birth date as `[DATE_OF_BIRTH]`. There are few possible birth dates, so someone who can send traces and read them could try each one until a code matches. The cost: two cards or two birth dates look the same. Only as a session or user ID does such a value keep a code, so that sessions and users stay apart. A masked value whose range overlaps another one can also be a label with no code.

Data stored before this format has the label alone (`[EMAIL]`). It stays as it is.

A session id or an end-user id that holds personal data (an email as `user.id`) becomes one long token. So does the value of [your own session key](self-hosting/sending-data.md#use-your-own-session-key). Grouping by user and by session still works. The token is keyed by the deployment's `TRACE_SIGNALS_HASH_SALT`: set it on a server (see [Turn it on](#turn-it-on)).

## What is stored

- The masked text, in every table.
- A count on each changed span: `ratel.pii.redacted`.
- One log line per batch with counts per type. No value.

The raw request body is not kept for a project that redacts.

A value that could not be checked is stored as `[REDACTION_FAILED]`. The original is never written.

## Limits

- It covers new data only.
- The ingest queue holds a request as sent, inside Ratel's own infrastructure, until a worker stores it.
- Names, addresses and health terms in free text stay readable when no rule finds them. There is no model that looks for them, and none is planned. Add your own rule for what you must hide.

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
