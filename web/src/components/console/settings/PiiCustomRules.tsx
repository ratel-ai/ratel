"use client";

import { Button } from "@ratel/design-system/button";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { useState } from "react";
import { CUSTOM_LIMITS, labelProblem, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import {
  draftLines,
  draftOfRow,
  labelOf,
  lineValueProblem,
  NEVER_MASK,
  NEW_RULE,
  RULES_EMPTY,
  RULES_JSON_NOTE,
  type RuleAction,
  type RuleDraft,
  ruleRows,
  ruleSummary,
  rulesJson,
  rulesOfJson,
  withLineKind,
  withLines,
  withLineValue,
  withoutLine,
  withoutRule,
  withRule,
} from "@/lib/ingest/pii/settings-view";
import { isLineEdit, RuleGuide, RuleLines, RulesReadout, RuleTester } from "./PiiRuleDialog";

/**
 * What the Label box takes: a label, and room for the brackets and spaces a reader types around
 * it (`[ ACCOUNT_ID ]`). `labelOf` takes them away, and the check says when the rest is too long.
 */
const LABEL_INPUT_CHARS = CUSTOM_LIMITS.labelChars + 8;

/**
 * The project's own rules: a row per label (and per never-mask list), an editor in a dialog, and
 * the whole list as JSON to copy or paste. A change here is kept by the page's Save, like a switch.
 */
export function CustomRules({
  rules,
  selection,
  canChange,
  onChange,
}: {
  rules: readonly PiiCustomRule[];
  /** The types the page has on: a never-mask rule is tested against them. */
  selection: PiiSelection;
  canChange: boolean;
  onChange: (rules: PiiCustomRule[]) => void;
}) {
  const [editing, setEditing] = useState<{ row: number | null; draft: RuleDraft } | null>(null);
  /** What the reader is typing in the table's last row, not yet a line of the rule. */
  const [adding, setAdding] = useState("");
  const [sample, setSample] = useState("");
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  /** The JSON as last read with "Check rules": what the read-out lists. */
  const [jsonRead, setJsonRead] = useState<string | null>(null);
  const rows = ruleRows(rules);
  const full = rules.length >= CUSTOM_LIMITS.rules;
  const draft = (next: Partial<RuleDraft>) =>
    editing && setEditing({ ...editing, draft: { ...editing.draft, ...next } });
  const lines = editing ? draftLines(editing.draft) : [];
  const masks = editing?.draft.action === "mask";
  const blocked =
    (masks && lines.some((line) => line.problem !== null || line.ask)) ||
    (lines.length === 0 && adding.trim() === "");
  const edit = (next: (draft: RuleDraft) => RuleDraft) => {
    if (!editing) return;
    setError(null);
    setEditing({ ...editing, draft: next(editing.draft) });
  };
  const close = () => {
    setEditing(null);
    setAdding("");
    setJson(null);
    setError(null);
    setSample("");
    setJsonRead(null);
  };

  return (
    <div className="flex max-w-3xl flex-col gap-3" data-pii-rules={rules.length}>
      {rows.length === 0 ? (
        <p className="text-ui text-fg-muted">{RULES_EMPTY}</p>
      ) : (
        <div className="flex flex-col divide-y divide-line rounded-md border border-line">
          {rows.map((row, index) => {
            const line = ruleSummary(row);
            return (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: a row has no id; its place is its key.
                key={index}
                data-pii-rule={row.action}
                className="grid items-center gap-x-4 gap-y-0.5 px-3 py-2 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto]"
              >
                <span className="truncate font-mono text-xs text-fg">{line.title}</span>
                <span className="min-w-0 truncate text-ui text-fg-muted">{line.detail}</span>
                {canChange ? (
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditing({ row: index, draft: draftOfRow(row) })}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => onChange(withoutRule(rules, index))}
                    >
                      Remove
                    </Button>
                  </div>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canChange ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={full}
            onClick={() => setEditing({ row: null, draft: NEW_RULE })}
          >
            Add rule
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            const text = rulesJson(rules);
            setJson(text);
            setJsonRead(text);
          }}
        >
          {canChange ? "Edit as JSON" : "View as JSON"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setGuide(true)}>
          How does it work?
        </Button>
      </div>

      <Dialog open={guide} onOpenChange={setGuide}>
        {guide ? (
          <DialogContent
            title="How rules work"
            className="w-[min(56rem,calc(100vw-2rem))]"
            footer={
              <Button type="button" variant="primary" onClick={() => setGuide(false)}>
                Done
              </Button>
            }
          >
            <RuleGuide />
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog
        open={editing !== null}
        onOpenChange={(next, details) => {
          if (next) return;
          // Escape in a value being changed puts that value back; it does not drop the draft.
          if (details.reason === "escape-key" && isLineEdit(details.event.target)) {
            details.cancel();
            return;
          }
          close();
        }}
      >
        {editing ? (
          <DialogContent
            title={editing.row === null ? "Add a rule" : "Edit the rule"}
            className="w-[min(40rem,calc(100vw-2rem))]"
            footer={
              <>
                <Button type="button" variant="ghost" onClick={close}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={blocked}
                  onClick={() => {
                    // A value still in the last row is part of the rule: it is added first, and
                    // the table shows it, with its problem or its question if it has one.
                    const draft =
                      adding.trim() === "" ? editing.draft : withLines(editing.draft, adding);
                    if (draft !== editing.draft) {
                      setAdding("");
                      setEditing({ ...editing, draft });
                      if (masks && draftLines(draft).some((line) => line.problem || line.ask))
                        return;
                    }
                    const next = withRule(rules, editing.row, draft);
                    if (!next.ok) return setError(next.error);
                    onChange(next.rules);
                    close();
                  }}
                >
                  {editing.row === null ? "Add rule" : "Apply"}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-4" data-pii-rule-editor>
              <Field
                label="What the rule does"
                description={editing.draft.action === "allow" ? NEVER_MASK.note : null}
              >
                {(control) => (
                  <Select
                    {...control}
                    options={[
                      { value: "mask", label: "Mask these values" },
                      { value: "allow", label: "Never mask these values" },
                    ]}
                    value={editing.draft.action}
                    onValueChange={(value) => draft({ action: value as RuleAction })}
                  />
                )}
              </Field>
              {editing.draft.action === "allow" ? null : (
                <Field
                  label="Label"
                  description={`What a value becomes: [${labelOf(editing.draft.label) || "LABEL"}], with a code that tells two values apart. Letters, digits and _.`}
                  error={
                    editing.draft.label.trim() === ""
                      ? null
                      : labelProblem(labelOf(editing.draft.label))
                  }
                >
                  {(control) => (
                    <Input
                      {...control}
                      value={editing.draft.label}
                      maxLength={LABEL_INPUT_CHARS}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="ACCOUNT_ID"
                      onChange={(event) => draft({ label: event.currentTarget.value })}
                    />
                  )}
                </Field>
              )}
              <RuleLines
                lines={lines}
                masks={masks}
                adding={adding}
                error={error}
                onAdding={setAdding}
                onAdd={(text) => {
                  edit((draft) => withLines(draft, text));
                  setAdding("");
                }}
                onValue={(from, to) => {
                  const problem = lineValueProblem(editing.draft, from, to);
                  if (problem) {
                    setError(problem);
                    return false;
                  }
                  edit((draft) => withLineValue(draft, from, to));
                  return true;
                }}
                onRemove={(value) => edit((draft) => withoutLine(draft, value))}
                onKind={(value, kind) => edit((draft) => withLineKind(draft, value, kind))}
              />
              <RuleTester
                draft={editing.draft}
                selection={selection}
                text={sample}
                onText={setSample}
                placeholder={
                  editing.draft.action === "allow"
                    ? NEVER_MASK.example.before
                    : "Account rtl_204816390527 of Project Falcon"
                }
              />
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={json !== null} onOpenChange={(next) => (next ? null : close())}>
        {json !== null ? (
          <DialogContent
            title="Your rules as JSON"
            className="w-[min(40rem,calc(100vw-2rem))]"
            footer={
              canChange ? (
                <>
                  <Button type="button" variant="ghost" onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      const next = rulesOfJson(json);
                      // A failed read shows its reason in the read-out below the box.
                      if (!next.ok) return setJsonRead(json);
                      onChange(next.rules);
                      close();
                    }}
                  >
                    Apply
                  </Button>
                </>
              ) : (
                <Button type="button" variant="primary" onClick={close}>
                  Done
                </Button>
              )
            }
          >
            <div className="flex flex-col gap-4" data-pii-rules-json>
              <Field label="Rules" description={RULES_JSON_NOTE}>
                {(control) => (
                  <Textarea
                    {...control}
                    className="min-h-64 font-mono text-xs"
                    value={json}
                    readOnly={!canChange}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setJson(event.currentTarget.value)}
                  />
                )}
              </Field>
              <RulesReadout
                text={jsonRead ?? json}
                pending={jsonRead !== json}
                onCheck={() => setJsonRead(json)}
              />
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
