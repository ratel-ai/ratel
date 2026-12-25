"use client";

import { Button } from "@ratel/design-system/button";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { useState } from "react";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import {
  askLine,
  type DraftLine,
  LINE_ANSWERS,
  markTitle,
  NEVER_MASK,
  RULES_EMPTY,
  RULES_LIMIT_NOTE,
  RULES_PLAIN,
  type RuleDraft,
  rulesOfJson,
  rulesReadout,
  testRule,
  VALUE_KINDS,
  type ValueKind,
} from "@/lib/ingest/pii/settings-view";

/**
 * The JSON editor's read-out: every value of the pasted rules with how Ratel reads it, as Add
 * rule shows it. It reads the JSON when the reader clicks "Check rules" (or Apply), not on every key.
 */
export function RulesReadout({
  text,
  pending,
  onCheck,
}: {
  text: string;
  /** The box holds JSON the read-out has not read yet. */
  pending: boolean;
  onCheck: () => void;
}) {
  const read = rulesOfJson(text);
  return (
    <div className="flex flex-col gap-1" data-pii-rules-readout data-pending={pending || undefined}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-ui font-medium text-fg">How Ratel reads each value</p>
        <Button type="button" size="sm" variant="outline" disabled={!pending} onClick={onCheck}>
          Check rules
        </Button>
      </div>
      {pending ? (
        <p className="text-xs text-fg-subtle">Check the rules to see how Ratel reads each value.</p>
      ) : null}
      {read.ok ? (
        read.rules.length === 0 ? (
          <p className="text-xs text-fg-subtle">{RULES_EMPTY}</p>
        ) : (
          <div className="flex max-h-56 flex-col divide-y divide-line overflow-y-auto rounded-md border border-line">
            {rulesReadout(read.rules).map((rule, index) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: a rule has no id; its place is its key.
                key={index}
                className="flex flex-col gap-0.5 px-3 py-1.5"
              >
                <span className="font-mono text-xs text-fg">{rule.title}</span>
                {rule.values.map(({ value, reads }) => (
                  <div
                    key={value}
                    data-pii-read={reads}
                    className="flex items-center gap-3 pl-3 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-fg-muted">{value}</span>
                    <span className="shrink-0 text-fg-subtle">{reads}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )
      ) : pending ? null : (
        <p className="text-xs text-danger">{read.error}</p>
      )}
    </div>
  );
}

/**
 * The rule's values as a table, which is also where they are written: a row per value with how
 * Ratel reads it (a picker to change it) and why a line fails, and a last row to add a value.
 * A value that could be a field name or a word waits for the reader's answer.
 * A value is read once it is in the table, not while it is typed. Pasting lines adds one row each.
 */
export function RuleLines({
  lines,
  masks,
  adding,
  error = null,
  onAdding,
  onAdd,
  onValue,
  onRemove,
  onKind,
}: {
  lines: readonly DraftLine[];
  /** A masking rule: each value has a kind. A never-mask rule lists exact values. */
  masks: boolean;
  /** The text in the last row, not yet a value of the rule. */
  adding: string;
  error?: string | null;
  onAdding: (text: string) => void;
  onAdd: (text: string) => void;
  /** Changes a value in place; false when the rule refuses it (the old value comes back). */
  onValue: (from: string, to: string) => boolean;
  onRemove: (value: string) => void;
  onKind: (value: string, kind: ValueKind) => void;
}) {
  const add = () => {
    if (adding.trim() !== "") onAdd(adding);
  };
  return (
    <div className="flex flex-col gap-1" data-pii-rule-lines>
      <p className="text-ui font-medium text-fg">
        {masks ? "How Ratel reads each line" : "Values that stay readable"}
      </p>
      <div className="flex flex-col divide-y divide-line rounded-md border border-line">
        <div className="flex max-h-64 flex-col divide-y divide-line overflow-y-auto">
          {lines.map((line) => (
            <div
              key={line.value}
              data-pii-line={masks ? (line.kind ?? "ask") : "allow"}
              className="flex flex-col gap-1 px-2 py-1.5"
            >
              <div className="flex items-center gap-2">
                <LineValue value={line.value} onValue={(to) => onValue(line.value, to)} />
                {masks && line.kind !== null ? (
                  <Select
                    aria-label={`What ${line.value} is`}
                    className="w-44 shrink-0"
                    options={VALUE_KINDS.map(({ value, label }) => ({ value, label }))}
                    value={line.kind}
                    onValueChange={(value) => onKind(line.value, value as ValueKind)}
                  />
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${line.value}`}
                  onClick={() => onRemove(line.value)}
                >
                  Remove
                </Button>
              </div>
              {masks && line.ask ? (
                <LineQuestion value={line.value} onKind={(kind) => onKind(line.value, kind)} />
              ) : masks && line.problem ? (
                <p className="px-1 text-xs text-danger">{line.problem}</p>
              ) : masks && line.hint ? (
                <p className="px-1 text-xs text-fg-subtle">{line.hint}</p>
              ) : null}
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 px-2 py-1.5" data-pii-line-new>
          <Input
            aria-label="Add a value"
            className="min-w-0 flex-1 font-mono text-xs"
            value={adding}
            autoComplete="off"
            spellCheck={false}
            placeholder={
              masks
                ? "Add a value: a word, a field name or a pattern"
                : `Add a value, like ${NEVER_MASK.example.value}`
            }
            onChange={(event) => onAdding(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              add();
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (!text.includes("\n")) return;
              event.preventDefault();
              onAdd(`${adding}${text}`);
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={adding.trim() === ""}
            onClick={add}
          >
            Add value
          </Button>
        </div>
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}

/** The question of a line that could be a field name or a word, with what each answer masks. */
function LineQuestion({ value, onKind }: { value: string; onKind: (kind: ValueKind) => void }) {
  return (
    <fieldset className="flex flex-col gap-1.5 px-1 pb-1">
      <legend className="mb-1 text-xs font-medium text-fg">{askLine(value)}</legend>
      {LINE_ANSWERS.map(({ kind, label, note }) => (
        <div key={kind} className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-32 shrink-0"
            data-pii-answer={kind}
            onClick={() => onKind(kind)}
          >
            {label}
          </Button>
          <span className="text-xs text-fg-muted">{note}</span>
        </div>
      ))}
    </fieldset>
  );
}

/**
 * Whether an Escape came from a value being changed in place: it puts the value back and leaves
 * the dialog open, so the reader keeps the rest of the draft.
 */
export function isLineEdit(target: unknown): boolean {
  const closest = (target as { closest?: unknown } | null)?.closest;
  if (typeof closest !== "function") return false;
  return closest.call(target, "[data-pii-line-value]") !== null;
}

/**
 * One value of the table, changed in place: it is read again when the reader leaves the box. A
 * change the rule refuses (a value it already has) puts the old value back.
 */
function LineValue({ value, onValue }: { value: string; onValue: (to: string) => boolean }) {
  const [text, setText] = useState(value);
  const commit = () => {
    if (!onValue(text)) setText(value);
  };
  return (
    <Input
      data-pii-line-value
      aria-label={`Value ${value}`}
      className="min-w-0 flex-1 font-mono text-xs"
      value={text}
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => setText(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          setText(value);
        }
      }}
    />
  );
}

/** What a rule can hold, before the list: each kind of line, how Ratel tells it, and an example. */
export function RuleGuide() {
  const rows = [
    ...VALUE_KINDS.map((kind) => ({
      id: kind.value,
      label: kind.label,
      note: kind.note,
      tells: kind.tells,
      example: kind.example,
    })),
    {
      id: "allow",
      label: NEVER_MASK.label,
      note: NEVER_MASK.note,
      tells: "Chosen in the rule: Never mask these values.",
      example: NEVER_MASK.example,
    },
  ];
  return (
    <div className="flex flex-col gap-2" data-pii-rule-guide>
      <p className="text-ui text-fg">{RULES_PLAIN}</p>
      <div className="overflow-x-auto rounded-md border border-line">
        <table className="w-full text-left text-ui">
          <thead className="text-xs text-fg-subtle">
            <tr className="border-b border-line">
              <th className="px-3 py-1.5 font-medium">A line can be</th>
              <th className="px-3 py-1.5 font-medium">What it does</th>
              <th className="px-3 py-1.5 font-medium">Example</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.id} data-pii-rule-kind={row.id} className="align-top">
                <td className="px-3 py-2 whitespace-nowrap text-fg">{row.label}</td>
                <td className="px-3 py-2 text-fg-muted">
                  {row.note}
                  <span className="mt-0.5 block text-xs text-fg-subtle">{row.tells}</span>
                </td>
                <td className="px-3 py-2 font-mono text-xs">
                  <span className="text-fg">{row.example.value}</span>
                  <span className="block text-fg-muted">
                    {row.example.before}
                    <span aria-hidden className="px-1.5 text-fg-faint">
                      →
                    </span>
                    <span className="sr-only"> becomes </span>
                    <span className="text-fg">{row.example.after}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-fg-subtle">{RULES_LIMIT_NOTE}</p>
    </div>
  );
}

/**
 * The editor's test box: text the reader pastes, and what the rule being written does to it, as
 * ingest would do it. Nothing leaves the page.
 */
export function RuleTester({
  draft,
  selection,
  text,
  onText,
  placeholder,
}: {
  draft: RuleDraft;
  selection: PiiSelection;
  text: string;
  onText: (text: string) => void;
  placeholder: string;
}) {
  const own = draft.values
    .split("\n")
    .some((value) => value.trim() !== "" && value.trim() === text.trim());
  const result =
    text.trim() === ""
      ? null
      : own
        ? {
            ok: false as const,
            error: `This is the rule itself. Paste a text the rule should mask, like: ${placeholder}`,
          }
        : testRule(draft, text, selection);
  return (
    <div className="flex flex-col gap-2" data-pii-rule-test>
      <Field
        label="Test the rule"
        description="Paste a text. The rule runs on it here, in your browser."
      >
        {(control) => (
          <Textarea
            {...control}
            className="min-h-20 font-mono text-xs"
            value={text}
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            onChange={(event) => onText(event.currentTarget.value)}
          />
        )}
      </Field>
      {result === null ? null : result.ok ? (
        <div className="flex flex-col gap-1" data-pii-rule-result>
          <p className="text-ui text-fg-muted">{result.summary}</p>
          <pre className="rounded-md border border-line bg-raised px-2.5 py-2 font-mono text-xs leading-6 whitespace-pre-wrap break-words text-fg">
            {result.parts.map((part, index) =>
              part.type ? (
                <mark
                  // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                  key={index}
                  data-pii-mark={part.type}
                  title={`${markTitle(part)}: ${part.original ?? ""}`}
                  className="pii-mark pii-still"
                >
                  {part.text}
                </mark>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                <span key={index}>{part.text}</span>
              ),
            )}
          </pre>
        </div>
      ) : (
        <p className="text-ui text-fg-muted" data-pii-rule-result="error">
          {result.error}
        </p>
      )}
    </div>
  );
}
