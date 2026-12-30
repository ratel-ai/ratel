# 35. Hallucination detection reads what the tools returned, with rules and no model

## Status

Accepted 2026-12-16. Rule version 5 of the hallucination reading
(`web/src/lib/readings/trace-signals/hallucinations/`).

## Context

Rule version 3 read only a turn's steps, the error text of failed calls and, for some turns, the
reply. A benchmark on the local demo databases showed:

- When the rules fired, they were mostly right: 22 of 26 checkable findings were correct.
- But they found 2 of the 56 hallucinations planted in the Site Copilot seed.
- Most misses were silent. The call worked, but with the wrong record (RFI-074 for RFI-047, the wrong
  project's id), or the reply contradicted the tool result (the 19th for the 21st).
- 10 misses were errors sent as codes (`result:http_404:project_not_found`), which the sentence
  rules did not read.
- OTLP ingest kept only `error.type`, so errors from OTLP senders carried no words.
- Two rules gave wrong findings. `value_not_allowed` fired on state errors ("not valid: a closed
  ticket cannot be set to …"). `unknown_reference` fired on records the person typed wrong.

## Decision

1. **Rules only, no model call.** The reading stays free and runs without a model key. Invented
   details (a value in the reply that no source gives) and argument-value anomalies (the 2025 rate
   table) are later work, through the model kit.
2. **Ingest keeps the error's words.** OTLP tool events get `payload.error_text`: the span's status
   message, else the exception message, cut to 500 characters. The project's PII Redaction masks
   the status message before derivation, as it masks the other attributes
   ([ADR 0024](0024-pii-redaction.md)). `error_message` stays the error type, because many readers
   group by it. The result's text is not kept. The reading reads `error_text` first.
3. **Codes are read as words.** `result:http_404:project_not_found` reads as "project not found",
   and `not_a_saved_task` as "not a saved task".
4. **The conversation is read in memory.** For turns with a call, the reading loads the messages,
   output and system prompt of the trace's model calls (`events.payload`). The last one holds the
   person's messages, each call's arguments and result, and the reply; the others hold what a helper
   agent's tools returned. Each call repeats the conversation so far, so they are read in small
   batches and only what each adds is kept. The text is dropped after the page. A row keeps kinds
   and ids only, as before.
5. **New kinds.**
   - Input: `wrong_reference`. The call sent an id that is a near miss of the one the person asked
     for (one swap or one changed character), or another id than the one a result gave for the
     record the person named.
   - A new group, answer, between input and completion:
     - `reply_contradicts_result`: the reply gives a day or a place that no source gives, where a
       tool returned something about the same thing. The reply's sentence and the call must share a
       word or an id, and text that the agent itself sent in the call does not count as a result.
     - `corrected_by_person`: the outcome reading stored that the next message corrected this
       turn, and the next turn changes a fact. Either the agent runs the same tool again with
       another short value, or it takes over a date, an id, a year or an amount that the person
       stated. A matter of taste, another text and a new request are not findings. It fires only on
       an answer: it has words, the last call worked, and the reply admits nothing.
6. **`unknown_reference` needs proof that the agent made up the id.** "Not found" alone does not say
   whose the id was. Where content exists, the id must be in no message, no earlier result and not
   in the system prompt, and the error must not name an id that the person gave. An error that names
   none may be about any id of the call, so each of them must have no source. The person's number
   with a prefix ("ticket 4521" for `TKT-4521`) or in another writing is theirs. Without content, it
   is a finding only when the agent then looked the id up with another tool and the same call worked.
7. **No `unsupported_reference` kind.** An id that no message or earlier result gave is common
   (ids from the system prompt or from memory): in Site Copilot, 70% of traces send one. So it does
   not mark a hallucination by itself.
8. **Amounts are not compared.** Replies round ("about $80,100"), so an amount check is noisy.
9. **The page says what it could not check.** Without tool content, `wrong_reference`,
   `reply_contradicts_result` and `unknown_reference` show as not checked. The answer group is not
   checked without content or replies. The page calls an agent trustworthy only when every kind was
   checked and at least half of the newest 100 turns with a tool call carry a reply in words.
   Whether a project sends it is read from the window's newest 500 captured model calls
   (`COVERAGE_EVENTS`): each check opens a call's whole message text, and a whole window took up
   to 16 s.
10. **A benchmark test guards recall and precision.** `benchmark.test.ts` runs the Site Copilot
    plan through the reading in memory. It requires at least 45 of the 56 planted hallucinations
    found by a kind that says what is wrong, a floor per planted kind, at least 16 corrected answers, and at most 5 findings on
    unplanted turns.
11. **A garbled id is read against every tool of the trace** (rule version 5). The reply gives an id
    that a tool returned with one slip in its letters (`SPH-202` for `SHP-202`), and that is in no
    message, no call and no result: `reply_contradicts_result`, evidence `id_differs`. A helper
    agent's tools count, read from its own model calls. A result that only repeats what an agent of
    the trace said before, such as the result of a handoff, does not: a helper can make the slip.
    The number must be the same and the letters at least three, and letters that a tool gives
    elsewhere in the window are another kind of record.
12. **An id that nothing gave is a finding only when the trace is whole** (rule version 5). The reply
    says `REF-789`, and no message, call, result or earlier reply of the conversation has it:
    `reply_contradicts_result`, evidence `id_not_returned`. Three guards keep it quiet: tools must
    return at least two ids with those letters as fields of their own in the window (so `SHA-256` is
    not a record), every result of the trace must be there and not cut, and the conversation must
    be read from its first turn. A wrong record, answer or "done" already found in the turn covers it.
13. **A finding must be about the thing it names** (rule version 5). Each case below was a false
    alarm in real traffic, and `false-alarms.test.ts` keeps it beside the real mistake it looks like.
    - A "done" counts only when the reply claims the action that failed ("I've added…" for
      `create_label`). A bare "Done." counts only when no other call of the turn did anything.
    - "Not enabled" or "not connected" is a setup problem, not a value the agent made up.
    - One word in capitals ("do THIS"), a common word, or the plural of a word in the trace is not a
      place.
    - A near id is a slip only when the request names at most 3 ids of that kind. An id inside a
      longer name (`fix/tk-471-remove-flag`, `scroll-mt-24`) and a day (`OCT-31`) are not records.
14. **No rule names a tool, a customer or a language of one product.** A rule compares forms (an id, a
    date, a short value) and roles (sent, returned, said), so it holds for any agent. The words
    around them are read in English only: ordinals and weekdays, "at" or "for" before a place, and
    the phrases that claim or admit something. In another language those rules find nothing, and
    the page does not say so yet.
15. **A turn is held only against its own calls.** A model with memory sends the earlier turns too.
    Their calls and messages are sources (an id or a date there is known), but never the call a
    finding sits on.
16. **A name counts only when it names one thing.** A record is matched by its whole name, and not
    when two records share it. A place counts only in a sentence about what the person asked, and
    never in an offer. An ordinal is a date only where no counted thing follows ("the 2nd floor").
    `clean-turns.test.ts` keeps each right answer that a rule once flagged, beside the mistake it
    looks like.
17. **When the trace does not settle it, there is no finding.** A wrong finding on a right answer
    costs more trust than a missed mistake.
    - An id that a tool gave first is one the agent chose, unless two digits are swapped. A record
      picked from a list, or named openly in the reply, does not stand in for the one the person
      mentions, unless the request is for that one ("for City Hall Annex").
    - A reply that gives a tool's date may add one it worked out. Full dates count as their weekday
      and day too.
    - An id written another way, a public one (`CVE-2021-44228`), or one in a turn with an image or
      a file is not called made up.
18. **Rates are compared only between windows read with the same rules.** Each run stores its rule
    version, and the change from the window before is shown only when full readings with today's
    version covered it.

## Consequences

- The benchmark finds 49 of 56 planted hallucinations. The 5 findings on unplanted
  turns are real mistakes the seed did not label.
- The content rules run only for projects that send content. Projects that send no tool content
  see these kinds as not checked. Content capture or checks in the SDK is a product decision.
- Precision wins over recall: a real invented id with no proof in the trace is not shown. Nor is a
  wrong date beside a right one, or an invented id in a conversation with an attachment.
- Known false alarms: a product name shaped like an id ("RTX-4080" beside a catalog's `RTX-5080`), an
  id only in the model's reasoning, which ingest keeps with the reply, and a wider name for a place
  ("Northern California" for San Francisco).
- `corrected_by_person` needs the next turn's conversation. A correction with none is not shown.
- The version bump makes the next reading rewrite each window.
