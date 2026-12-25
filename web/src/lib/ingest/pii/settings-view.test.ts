import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS, PII_TYPES } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  couldBeField,
  draftLines,
  draftOfRow,
  kindOfValue,
  labelOf,
  markTitle,
  NEW_RULE,
  PII_FIELD_ONLY,
  PREVIEW_SAMPLE,
  pageSettings,
  pageStateOf,
  previewOf,
  resetTemplate,
  ruleRows,
  ruleSummary,
  rulesJson,
  rulesOfJson,
  SAVE_FAILED,
  sameSettings,
  savePage,
  settingsOfPage,
  testRule,
  typeGroups,
  withGroup,
  withLineKind,
  withLineValue,
  withoutRule,
  withRule,
  withType,
} from "@/lib/ingest/pii/settings-view";

const settings: PiiSettings = { ...DEFAULT_PII_SETTINGS, enabled: true };
const checked = (choice: PiiSettings) =>
  typeGroups(choice)
    .flatMap((group) => group.types)
    .filter((row) => row.checked).length;

/** A mask without its code: `[EMAIL_3f9a1c]` as `[EMAIL]`. */
const plain = (text: string) => text.replace(/_[0-9a-f]{6}\]/g, "]");

test("one template with every type on; a switch is kept as a difference from it", () => {
  assert.equal(checked(settings), PII_TYPE_IDS.length);
  const noIp = withType(settings, "IP_ADDRESS", false);
  assert.deepEqual(noIp.overrides, { IP_ADDRESS: false });
  assert.equal(checked(noIp), PII_TYPE_IDS.length - 1);
  // Switched back: it is the template again, and nothing is stored about it.
  assert.deepEqual(withType(noIp, "IP_ADDRESS", true).overrides, {});
  assert.deepEqual(resetTemplate(withType(noIp, "EMAIL", false)).overrides, {});
});

test("what the page saves: the template with the reader's switches and rules", () => {
  const stored = withType(settings, "IP_ADDRESS", false);
  const state = pageStateOf(stored);
  assert.deepEqual(settingsOfPage(state), stored);
  const edited = { ...state, selection: withGroup(state.selection, "contact", false) };
  assert.deepEqual(settingsOfPage(edited).overrides, {
    EMAIL: false,
    PHONE: false,
    IP_ADDRESS: false,
  });
});

test("two choices are the same when they identify the same types the same way", () => {
  assert.ok(sameSettings(settings, withType(withType(settings, "EMAIL", false), "EMAIL", true)));
  assert.ok(!sameSettings(settings, withType(settings, "EMAIL", false)));
  assert.ok(!sameSettings(settings, { ...settings, enabled: false }));
});

test("the page masks with a token per value, whatever style a stored choice holds", () => {
  const stored: PiiSettings = { ...settings, maskStyle: "label" };
  assert.equal(pageSettings(stored).maskStyle, "hashed");
  // A stored style is not a change the reader has to save.
  assert.ok(sameSettings(stored, settings));
  for (const choice of [settings, stored, { ...settings, maskStyle: "partial" as const }]) {
    const masked = previewOf("mail ana.rios@example.com", choice).map((part) => part.text);
    assert.equal(masked.length, 2);
    assert.match(masked[1], /^\[EMAIL_[0-9a-f]{6}\]$/);
    const card = typeGroups(choice)
      .flatMap((group) => group.types)
      .find((row) => row.id === "CREDIT_CARD");
    assert.match(card?.masked ?? "", /^\[CARD_[0-9a-f]{6}\]$/);
  }
  // Two people stay two people, and one person stays one.
  const [ana, bruno, again] = previewOf(
    "ana@example.com bruno@example.com Ana@example.com",
    settings,
  )
    .filter((part) => part.type)
    .map((part) => part.text);
  assert.notEqual(ana, bruno);
  assert.equal(ana, again);
});

test("the list has every type once, each with an example that the rules mask", () => {
  const rows = typeGroups(settings).flatMap((group) => group.types);
  assert.deepEqual(rows.map((row) => row.id).sort(), [...PII_TYPE_IDS].sort());
  for (const row of rows) {
    assert.notEqual(row.masked, row.original, row.id);
    assert.ok(!row.original.includes("\n") && row.original.length <= 44, row.id);
  }
  assert.deepEqual(
    rows.filter((row) => row.badge === PII_FIELD_ONLY).map((row) => row.id),
    PII_TYPES.filter((type) => type.found === "field").map((type) => type.id),
  );
  const email = rows.find((row) => row.id === "EMAIL");
  assert.equal(email?.checked, true);
  assert.match(email?.masked ?? "", /^\[EMAIL_[0-9a-f]{6}\]$/);
});

test("each masked part of the preview has its original and a title", () => {
  const parts = previewOf(PREVIEW_SAMPLE, settings);
  const masked = parts.map((part) => part.text).join("");
  assert.match(masked, /My email is \[EMAIL_\w{6}\] and my phone is \[PHONE_\w{6}\]\./);
  assert.match(masked, /"first_name":"\[NAME_\w{6}\]"/);
  // A name after "my name is" is found in free text too.
  assert.match(masked, /^Hi, my name is \[NAME_\w{6}\]\./);
  const email = parts.find((part) => part.type === "EMAIL");
  assert.deepEqual(
    [plain(email?.text ?? ""), email?.original, email && markTitle(email)],
    ["[EMAIL]", "ana.rios@example.com", "Email addresses"],
  );
  // Inside JSON too: the original is the value, not its JSON spelling.
  const iban = parts.find((part) => part.type === "IBAN");
  assert.equal(iban?.original, "ES91 2100 0418 4502 0005 1332");
  for (const part of parts) if (part.type) assert.ok(part.original, part.text);
  // A type switched off is left as it is.
  const noContact = withGroup(settings, "contact", false);
  assert.match(
    previewOf(PREVIEW_SAMPLE, noContact)
      .map((part) => part.text)
      .join(""),
    /My email is ana\.rios@example\.com and my phone is \+34 612 345 678\./,
  );
});

test("a category switches all its types at once, and shows whether it is on in full or in part", () => {
  const chosen = (selection: PiiSettings) =>
    Object.fromEntries(typeGroups(selection).map((group) => [group.id, group.chosen]));
  assert.ok(Object.values(chosen(settings)).every((value) => value === "all"));
  const noContact = withGroup(settings, "contact", false);
  assert.deepEqual(noContact.overrides, { EMAIL: false, PHONE: false });
  assert.equal(chosen(noContact).contact, "none");
  assert.equal(chosen(withType(noContact, "EMAIL", true)).contact, "some");
  assert.deepEqual(withGroup(noContact, "contact", true).overrides, {});
});

test("one rule holds words, field names and patterns: each line is read as what it looks like", () => {
  const draft = {
    ...NEW_RULE,
    label: "account id",
    values: "Project Falcon\n\n policy_number \n*_account_id\nrtl_[0-9]{12}\nProject Falcon",
  };
  assert.deepEqual(
    draftLines(draft).map((line) => [line.value, line.kind]),
    [
      ["Project Falcon", "terms"],
      ["policy_number", "fields"],
      ["*_account_id", "fields"],
      ["rtl_[0-9]{12}", "patterns"],
    ],
  );
  const added = withRule([], null, draft);
  assert.deepEqual(added, {
    ok: true,
    rules: [
      { kind: "terms", label: "ACCOUNT_ID", values: ["Project Falcon"] },
      { kind: "fields", label: "ACCOUNT_ID", values: ["policy_number", "*_account_id"] },
      { kind: "patterns", label: "ACCOUNT_ID", values: ["rtl_[0-9]{12}"] },
    ],
  });
  assert.ok(added.ok);
  // One row per label, and the editor reads it back as it was written.
  const rows = ruleRows(added.rules);
  assert.equal(rows.length, 1);
  assert.deepEqual(ruleSummary(rows[0]), {
    title: "[ACCOUNT_ID]",
    detail:
      "Words: Project Falcon · Field names: policy_number, *_account_id · Patterns: rtl_[0-9]{12}",
  });
  assert.deepEqual(draftOfRow(rows[0]), {
    action: "mask",
    label: "ACCOUNT_ID",
    values: "Project Falcon\npolicy_number\n*_account_id\nrtl_[0-9]{12}",
    kinds: {},
  });
  // A line read wrongly is changed by hand, and the change is kept.
  const word = withLineKind(draft, "policy_number", "terms");
  assert.deepEqual(word.kinds, { policy_number: "terms" });
  assert.deepEqual(withLineKind(word, "policy_number", "fields").kinds, {});
  const changed = withRule(added.rules, 0, word);
  assert.ok(changed.ok);
  assert.deepEqual(draftOfRow(ruleRows(changed.rules)[0]).kinds, { policy_number: "terms" });
  // Never mask is a row of its own; a row is removed whole.
  const both = withRule(added.rules, null, {
    ...NEW_RULE,
    action: "allow",
    values: "support@acme.example",
  });
  assert.ok(both.ok);
  assert.deepEqual(
    ruleRows(both.rules).map((row) => [row.action, row.label]),
    [
      ["mask", "ACCOUNT_ID"],
      ["allow", null],
    ],
  );
  assert.deepEqual(withoutRule(both.rules, 0), [
    { kind: "allow", values: ["support@acme.example"] },
  ]);
  // A second rule under the same label is refused: the first one is edited instead.
  const twice = withRule(added.rules, null, { ...NEW_RULE, label: "ACCOUNT_ID", values: "x1" });
  assert.deepEqual(twice, {
    ok: false,
    error: "A rule labelled [ACCOUNT_ID] exists. Edit it to add values.",
  });
  const empty = withRule([], null, { ...NEW_RULE, label: "X" });
  assert.ok(!empty.ok && /^needs at least one value/.test(empty.error));
  assert.equal(labelOf(" policy-number 2 "), "POLICY_NUMBER_2");
});

test("your rules: one line each, and as JSON both ways", () => {
  const rules = [
    { kind: "terms", label: "PROJECT", values: ["Falcon", "Bluebird", "Heron", "Osprey"] },
    { kind: "allow", values: ["Acme Travel"] },
  ] as const;
  const rows = ruleRows(rules as never);
  assert.deepEqual(ruleSummary(rows[0]), {
    title: "[PROJECT]",
    detail: "Words: Falcon, Bluebird, Heron and 1 more",
  });
  assert.deepEqual(ruleSummary(rows[1]), { title: "Never mask", detail: "Acme Travel" });
  const json = rulesJson(rules as never);
  assert.deepEqual(JSON.parse(json), {
    rules: [
      { label: "PROJECT", values: ["Falcon", "Bluebird", "Heron", "Osprey"] },
      { never_mask: ["Acme Travel"] },
    ],
  });
  assert.deepEqual(rulesOfJson(json), { ok: true, rules });
  // The stored form, with a kind, still pastes: an older copy keeps working.
  assert.deepEqual(rulesOfJson(JSON.stringify(rules)), { ok: true, rules });
  assert.deepEqual(rulesOfJson("{"), { ok: false, error: "The text is not JSON." });
  assert.ok(!rulesOfJson('{"rules":[{"kind":"regex"}]}').ok);
});

test("JSON reads each value as Add rule does, with no kind to write", () => {
  const read = rulesOfJson(
    JSON.stringify({
      rules: [
        {
          label: "api key",
          values: ["rtl_[0-9]{12}", "Project Falcon", "api_key", "k-77"],
          read_as: { "k-77": "pattern" },
        },
        { never_mask: ["support@acme.example"] },
      ],
    }),
  );
  assert.deepEqual(read, {
    ok: true,
    rules: [
      { kind: "terms", label: "API_KEY", values: ["Project Falcon"] },
      { kind: "fields", label: "API_KEY", values: ["api_key"] },
      { kind: "patterns", label: "API_KEY", values: ["rtl_[0-9]{12}", "k-77"] },
      { kind: "allow", values: ["support@acme.example"] },
    ],
  });
  assert.ok(read.ok);
  // What it writes back names only the value read another way.
  assert.deepEqual(JSON.parse(rulesJson(read.rules)).rules[0], {
    label: "API_KEY",
    values: ["Project Falcon", "api_key", "rtl_[0-9]{12}", "k-77"],
    read_as: { "k-77": "pattern" },
  });
  const fail = (rules: unknown) => {
    const out = rulesOfJson(JSON.stringify({ rules }));
    assert.ok(!out.ok);
    return out.error;
  };
  assert.match(fail([{ values: ["a"] }]), /^Rule 1: needs a "label"/);
  assert.match(fail([{ label: "X", values: "a" }]), /"values" is a list of texts/);
  assert.match(
    fail([{ label: "X", values: ["a"], read_as: { a: "regex" } }]),
    /"word", "field" or "pattern"/,
  );
  assert.match(
    fail([{ label: "X", values: ["a"], read_as: { b: "word" } }]),
    /names "b", which is not in "values"/,
  );
  assert.match(
    fail([
      { label: "OK", values: ["Bluebird"] },
      { label: "X", values: ["rtl_[0-9"] },
    ]),
    /^Rule 2: "rtl_\[0-9" is not a pattern/,
  );
  assert.match(fail([{ never_mask: "a" }]), /"never_mask" is a list of texts/);
  assert.match(
    rulesOfJson('{"rules": 3}').ok ? "" : (rulesOfJson('{"rules": 3}') as { error: string }).error,
    /\{ "rules": \[ … \] \}/,
  );
});

test("your rules are in what Save stores, and in the preview", () => {
  const rules = [{ kind: "terms" as const, label: "PROJECT", values: ["Bluebird"] }];
  const saved = settingsOfPage(pageStateOf({ ...DEFAULT_PII_SETTINGS, rules }));
  assert.deepEqual(saved.rules, rules);
  assert.ok(!sameSettings(saved, { ...saved, rules: [] }));
  const parts = previewOf("Ship Bluebird today", saved);
  assert.deepEqual(
    parts.map((part) => [
      plain(part.text),
      part.type ?? null,
      part.label ?? null,
      part.original ?? null,
    ]),
    [
      ["Ship ", null, null, null],
      ["[PROJECT]", "CUSTOM", "PROJECT", "Bluebird"],
      [" today", null, null, null],
    ],
  );
  assert.equal(markTitle(parts[1]), "Your rule [PROJECT]");
});

test("a line that could be a field name or a word is asked about, and never guessed", () => {
  for (const value of ["full name", "Display Name", "mobile", "city", "policy number", "email"]) {
    assert.ok(couldBeField(value), value);
    const [line] = draftLines({ ...NEW_RULE, values: value });
    assert.deepEqual([line.kind, line.ask], [null, true], value);
  }
  for (const value of ["Project Falcon", "Bluebird", "policy_number", "rtl_[0-9]{12}", "k-77"]) {
    assert.ok(!couldBeField(value), value);
    assert.equal(draftLines({ ...NEW_RULE, values: value })[0].ask, false, value);
  }
  const draft = { ...NEW_RULE, label: "HIDDEN", values: "full name" };
  const refused = withRule([], null, draft);
  assert.ok(!refused.ok && /"full name" is a field name or a word/.test(refused.error));
  const selection = { preset: "standard" as const, overrides: {} };
  assert.ok(!testRule(draft, "x", selection).ok);

  // As a field: the value goes, in every spelling of the name.
  const field = withLineKind(draft, "full name", "fields");
  const tested = testRule(field, '{"full_name":"acme/shop"}', selection);
  assert.ok(tested.ok);
  assert.equal(plain(tested.parts.map((part) => part.text).join("")), '{"full_name":"[HIDDEN]"}');
  // As a word: the choice is kept through Save, the editor and JSON.
  const word = withLineKind(draft, "full name", "terms");
  assert.equal(draftLines(word)[0].kind, "terms");
  const added = withRule([], null, word);
  assert.ok(added.ok);
  assert.deepEqual(added.rules, [{ kind: "terms", label: "HIDDEN", values: ["full name"] }]);
  assert.deepEqual(draftOfRow(ruleRows(added.rules)[0]).kinds, { "full name": "terms" });
  assert.deepEqual(rulesOfJson(rulesJson(added.rules)), added);
  // A value changed after the answer is a new value: it is asked about again.
  assert.equal(draftLines(withLineValue(field, "full name", "city"))[0].ask, true);
  // Pasted JSON says how to answer.
  const pasted = rulesOfJson('{"rules":[{"label":"X_ID","values":["mobile"]}]}');
  assert.ok(!pasted.ok && /^Rule 1: .*"mobile".*"read_as"/.test(pasted.error));
  assert.ok(
    rulesOfJson('{"rules":[{"label":"X_ID","values":["mobile"],"read_as":{"mobile":"field"}}]}').ok,
  );
});

test("Ratel tells a pattern, a field name and a word apart", () => {
  for (const pattern of [
    "^ORD-\\d{5}$",
    "\\w+@acme",
    "user.*",
    "[0-9]{4}",
    "(foo|bar)",
    "(?i)secret",
  ]) {
    assert.equal(kindOfValue(pattern), "patterns", pattern);
  }
  for (const field of ["policy_number", "claim.policy_number", "policyNumber", "*_policy_id"]) {
    assert.equal(kindOfValue(field), "fields", field);
  }
  for (const word of [
    "Project Falcon",
    "Bluebird",
    "support@acme.example",
    "C++",
    "rtl_2048",
    "PROJECT-FALCON",
  ]) {
    assert.equal(kindOfValue(word), "terms", word);
  }
  // A broken pattern says why, and a slow one says how to make it fast.
  const lines = draftLines({ ...NEW_RULE, values: "rtl_[0-9\n[A-Z]{3}-[0-9]{4}\nrtl_[0-9]{12}" });
  assert.match(lines[0].problem ?? "", /not a pattern Ratel can run/);
  assert.match(lines[1].hint ?? "", /does not start with fixed text/);
  assert.deepEqual([lines[2].problem, lines[2].hint], [null, null]);
});

test("a never-mask rule is tested against the types the page has on", () => {
  const selection = { preset: "standard" as const, overrides: {} };
  const text = "Write to support@acme.example or ana.rios@example.com";
  const kept = testRule(
    { ...NEW_RULE, action: "allow", values: "support@acme.example" },
    text,
    selection,
  );
  assert.ok(kept.ok);
  assert.equal(kept.summary, "Keeps 1 value readable that Ratel would mask.");
  assert.equal(
    plain(kept.parts.map((part) => part.text).join("")),
    "Write to support@acme.example or [EMAIL]",
  );
  const none = testRule({ ...NEW_RULE, label: "X", values: "Falcon" }, text, selection);
  assert.ok(none.ok && none.summary === "This rule masks nothing in this text.");
  const unlabelled = testRule({ ...NEW_RULE, values: "Falcon" }, text, selection);
  assert.ok(!unlabelled.ok);
  const mixed = testRule(
    { ...NEW_RULE, label: "ACCOUNT_ID", values: "rtl_[0-9]{12}\nProject Falcon" },
    "Account rtl_204816390527 of Project Falcon",
    selection,
  );
  assert.ok(mixed.ok);
  assert.equal(mixed.summary, "Masks 2 values.");
});

test("a name with a capital inside is a word unless it reads as camelCase of two words", () => {
  for (const word of ["iPhone", "eBay", "Acme_Corp", "Project.Falcon", "McDonald"]) {
    assert.equal(kindOfValue(word), "terms", word);
  }
  for (const field of ["policyNumber", "claim.policy_number", "user_id", "*.email"]) {
    assert.equal(kindOfValue(field), "fields", field);
  }
});

test("Save keeps what it stored; a refused or failed save keeps the page's changes", async () => {
  const saved = pageSettings(DEFAULT_PII_SETTINGS);
  const state = pageStateOf(DEFAULT_PII_SETTINGS);
  const next = settingsOfPage({ ...state, enabled: true });
  assert.ok(!sameSettings(next, saved), "a switch is a change to save");

  const ok = await savePage(next, saved, async () => ({ ok: true }));
  assert.deepEqual(ok, { saved: next, error: null, toast: "PII Redaction is on" });
  assert.ok(sameSettings(settingsOfPage({ ...state, enabled: true }), ok.saved), "no change left");

  const refused = await savePage(next, saved, async () => ({ ok: false, error: "No." }));
  assert.deepEqual(refused, { saved, error: "No.", toast: null });
  assert.ok(!sameSettings(next, refused.saved), "the change is still there to save");

  const thrown = await savePage(next, saved, async () => {
    throw new Error("network");
  });
  assert.deepEqual(thrown, { saved, error: SAVE_FAILED, toast: null });
});

test("JSON Apply puts the rules on the page as a change to save", () => {
  const state = pageStateOf({ ...DEFAULT_PII_SETTINGS, enabled: true });
  const saved = settingsOfPage(state);
  const read = rulesOfJson('{"rules":[{"label":"policy","values":["policy_number"]}]}');
  assert.ok(read.ok);
  const applied = settingsOfPage({ ...state, rules: read.rules });
  assert.deepEqual(applied.rules, [{ kind: "fields", label: "POLICY", values: ["policy_number"] }]);
  assert.ok(!sameSettings(applied, saved));
  assert.deepEqual(rulesOfJson("{"), { ok: false, error: "The text is not JSON." });
});
