# 30. Hallucination detection reads what the tools returned, with rules and no model

## Status

Accepted 2026-12-16. Rule version 4 of the hallucination reading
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
- OTLP ingest kept only `error.type`, so no customer error carried words.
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
4. **The conversation is read in memory.** For turns with a call, the reading loads the last model
   call's messages and output (`events.payload`). These hold the person's messages, each call's
   arguments and result, and the reply. The text is dropped after the page. A row keeps kinds and
   ids only, as before.
5. **New kinds.**
   - Input: `wrong_reference`. The call sent an id that is a near miss of the one the person asked
     for (one swap or one changed character), or another id than the one a result gave for the
     record the person named.
   - A new group, answer, between input and completion:
     - `reply_contradicts_result`: the reply gives a day or a place that no source gives, where a
       result gave another one of the same form.
     - `corrected_by_person`: the outcome reading stored that the next message corrected this
       turn. It fires only on an answer: the last call worked, and the reply admits nothing.
6. **`unknown_reference` needs the agent's own id.** Where content exists, a record the person
   named (in their messages, or named by the error) is the person's typo and is not a finding.
7. **No `unsupported_reference` kind.** An id that no message or earlier result gave is common
   (ids from the system prompt or from memory): in Site Copilot, 70% of traces send one. So it does
   not mark a hallucination by itself.
8. **Amounts are not compared.** Replies round ("about $80,100"), so an amount check is noisy.
9. **The page says what it could not check.** Without tool content, `wrong_reference` and
   `reply_contradicts_result` show as not checked. The answer group is not checked without content
   or replies.
10. **A benchmark test guards recall and precision.** `benchmark.test.ts` runs the Site Copilot
    plan through the reading in memory. It requires at least 45 of the 56 planted hallucinations
    found, a floor per planted kind, and at most 6 findings on unplanted turns.

## Consequences

- At rule version 4, the benchmark finds 49 of 56 planted hallucinations. The 6 findings on unplanted
  turns are 4 real mistakes the seed did not label and 2 false `corrected_by_person`. In both
  false ones, the next turn's own failure apology reads as a concession.
- The content rules run only for projects that send content. No customer sends tool content today,
  so for them the new kinds show as not checked. Content capture or checks in the SDK is a product
  decision.
- The precision of `corrected_by_person` on real traffic is not known: people also correct a
  preference. Review it before the switch goes on for customers.
- The version bump makes the next reading rewrite each window.
