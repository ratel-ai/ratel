"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import type { PiiGroup, PiiType } from "@/lib/ingest/pii/catalogue";
import { CUSTOM_LIMITS, labelProblem, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  type DraftLine,
  draftLines,
  draftOfRow,
  labelOf,
  markTitle,
  NEVER_MASK,
  NEW_RULE,
  type PageState,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  PREVIEW_SAMPLE,
  pageSettings,
  pageStateOf,
  previewOf,
  RULES_EMPTY,
  RULES_JSON_NOTE,
  RULES_LIMIT_NOTE,
  RULES_PLAIN,
  RULES_TITLE,
  type RuleAction,
  type RuleDraft,
  resetTemplate,
  ruleRows,
  ruleSummary,
  rulesJson,
  rulesOfJson,
  rulesReadout,
  sameSettings,
  settingsOfPage,
  type TypeGroup,
  testRule,
  typeGroups,
  VALUE_KINDS,
  type ValueKind,
  withGroup,
  withLineKind,
  withLines,
  withLineValue,
  withoutLine,
  withoutRule,
  withRule,
  withType,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-6";
/**
 * What the Label box takes: a label, and room for the brackets and spaces a reader types around
 * it (`[ ACCOUNT_ID ]`). `labelOf` takes them away, and the check says when the rest is too long.
 */
const LABEL_INPUT_CHARS = CUSTOM_LIMITS.labelChars + 8;

/**
 * Settings > Privacy: whether the project redacts and, once it does, what it identifies (one
 * template the reader switches), the project's own rules, and a preview that runs the rules of
 * ingest on the page. A value is masked as the name of its type (`[EMAIL]`).
 */
export function PiiRedactionForm({
  projectId,
  initial,
  canChange,
}: {
  projectId: string;
  initial: PiiSettings;
  canChange: boolean;
}) {
  const [saved, setSaved] = useState(() => pageSettings(initial));
  const [state, setState] = useState<PageState>(() => pageStateOf(initial));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const settings = settingsOfPage(state);
  const dirty = !sameSettings(settings, saved);
  const change = (next: (selection: PiiSelection) => PiiSelection) =>
    setState({ ...state, selection: next(state.selection) });

  return (
    <form
      className="flex flex-col gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await savePiiSettingsAction(projectId, settings);
          if (result.ok) {
            setSaved(settings);
            toast({
              title: settings.enabled ? "PII Redaction is on" : "PII Redaction is off",
              tone: "success",
            });
          } else setError(result.error);
        });
      }}
    >
      <Section title="PII Redaction">
        <Switch
          label={PII_SWITCH_LABEL}
          checked={state.enabled}
          disabled={!canChange}
          onCheckedChange={(enabled) => setState({ ...state, enabled })}
        />
      </Section>

      {state.enabled ? (
        <div className="flex flex-col gap-8" data-pii-on>
          <Section title="What to identify">
            <CategoryList
              selection={state.selection}
              canChange={canChange}
              onSwitchGroup={(group, on) => change((it) => withGroup(it, group, on))}
              onSwitch={(type, on) => change((it) => withType(it, type, on))}
              onReset={() => change(resetTemplate)}
            />
          </Section>

          <Section title={RULES_TITLE}>
            <CustomRules
              rules={state.rules}
              selection={state.selection}
              canChange={canChange}
              onChange={(rules) => setState({ ...state, rules })}
            />
          </Section>

          <Section title="Preview">
            <PreviewPane settings={settings} />
          </Section>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {canChange ? (
        <div className="sticky bottom-0 -mx-1 flex items-center gap-3 border-t border-line bg-app px-1 py-3">
          <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
            Save
          </Button>
          {dirty ? (
            <p className="text-ui text-fg-muted">You have changes that are not saved.</p>
          ) : null}
        </div>
      ) : (
        <p className="text-ui text-fg-muted">{PII_READ_ONLY}</p>
      )}
    </form>
  );
}

/**
 * One text, as it will be stored: each masked value has a soft orange haze, and fades softly
 * between the reader's text and its mask. "Edit text" turns the same box into a text field. A reader who asked for less motion sees the masks, with the original in the tooltip.
 */
export function PreviewPane({
  settings,
  initialText = PREVIEW_SAMPLE,
}: {
  settings: PiiSettings;
  initialText?: string;
}) {
  const [text, setText] = useState(initialText);
  const [editing, setEditing] = useState(false);
  const reduced = usePrefersReducedMotion();
  const parts = previewOf(text, settings);
  const pane = useRef<HTMLPreElement>(null);
  // A mark React makes anew (a type switched, the text edited) would start its fade from zero,
  // out of step with the others. Every mark runs on the page's clock instead, so all flash together.
  useLayoutEffect(() => {
    if (pane.current) syncPreviewAnimations(pane.current);
  });

  return (
    <div
      className="flex max-w-5xl flex-col gap-2"
      data-pii-preview={editing ? "editing" : "showing"}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui text-fg-muted">
          {editing ? "Type or paste text, then show the masking." : null}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={() => setEditing(!editing)}>
          {editing ? "Show masking" : "Edit text"}
        </Button>
      </div>
      {editing ? (
        <Textarea
          aria-label="Preview text"
          className={`${PANE} resize-y`}
          value={text}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          onChange={(event) => setText(event.currentTarget.value)}
        />
      ) : (
        <pre
          ref={pane}
          data-preview-text
          className={`${PANE} overflow-auto whitespace-pre-wrap break-words border-line bg-raised px-2.5 py-2 text-fg`}
        >
          {parts.map((part, index) =>
            part.type ? (
              <mark
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                key={index}
                data-pii-mark={part.type}
                title={
                  reduced
                    ? `${markTitle(part)}: ${part.original ?? ""} is stored as ${part.text}`
                    : `${markTitle(part)}: stored as ${part.text}`
                }
                className="pii-mark"
              >
                <span aria-hidden className="pii-flip">
                  <span data-side="original">{part.original ?? part.text}</span>
                  <span data-side="masked">{part.text}</span>
                </span>
                <span className="sr-only">{part.text}</span>
              </mark>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
              <span key={index}>{part.text}</span>
            ),
          )}
        </pre>
      )}
    </div>
  );
}

/**
 * Puts every preview fade and haze under `root` on one beat: each starts at the document
 * timeline's zero, so a mark added later joins the beat and the others do not restart.
 */
export function syncPreviewAnimations(root: Element): void {
  if (typeof root.getAnimations !== "function") return;
  for (const animation of root.getAnimations({ subtree: true })) {
    const name = (animation as Partial<CSSAnimation>).animationName ?? "";
    if (name.startsWith("pii-") && animation.startTime !== 0) animation.startTime = 0;
  }
}

/**
 * The template: a row per category, with one box for the whole category. A row opens in place to
 * list the category's types with their examples, where single types switch.
 */
function CategoryList({
  selection,
  canChange,
  onSwitchGroup,
  onSwitch,
  onReset,
}: {
  selection: PiiSelection;
  canChange: boolean;
  onSwitchGroup: (group: PiiGroup, on: boolean) => void;
  onSwitch: (type: PiiType, on: boolean) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<PiiGroup>>(() => new Set());
  const changed = Object.keys(selection.overrides).length > 0;
  const groups = typeGroups(selection);
  const all = groups.flatMap((group) => group.types);
  const count = all.filter((type) => type.checked).length;
  const toggle = (group: PiiGroup) => {
    const next = new Set(open);
    if (!next.delete(group)) next.add(group);
    setOpen(next);
  };
  return (
    <div className="flex flex-col gap-3" data-pii-template>
      <div className="flex h-7 items-center gap-3" data-pii-count-row>
        <p className="text-ui text-fg-muted">
          {count} of {all.length} types on.
        </p>
        {canChange && changed ? (
          <div data-reset>
            <Button type="button" size="sm" variant="outline" onClick={onReset}>
              Reset to template
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex max-w-3xl flex-col divide-y divide-line rounded-md border border-line">
        {groups.map((group) => {
          const on = group.types.filter((type) => type.checked).length;
          const expanded = open.has(group.id);
          const panel = `pii-types-${group.id}`;
          return (
            <div
              key={group.id}
              data-pii-group={group.id}
              data-chosen={group.chosen}
              data-open={expanded ? "" : undefined}
              className="flex flex-col"
            >
              <div className="flex items-center gap-2 px-3 py-1.5">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={panel}
                  aria-label={`${expanded ? "Hide" : "Show"} the types of ${group.label}`}
                  onClick={() => toggle(group.id)}
                  className="-ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <ChevronRight
                    aria-hidden
                    className={`size-3.5 transition-transform duration-160 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
                  />
                </button>
                <Checkbox
                  label={group.label}
                  checked={group.chosen === "all"}
                  indeterminate={group.chosen === "some"}
                  disabled={!canChange}
                  onCheckedChange={() => onSwitchGroup(group.id, group.chosen !== "all")}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => toggle(group.id)}
                  className="ml-auto text-ui text-fg-subtle hover:text-fg"
                >
                  {on} of {group.types.length} types
                </button>
              </div>
              <div
                id={panel}
                data-pii-panel={expanded ? "open" : "closed"}
                aria-hidden={!expanded}
                inert={!expanded}
                className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
              >
                <div className="relative min-h-0 overflow-hidden">
                  <div className="border-t border-line bg-raised/40 py-1 pr-3 pl-10">
                    <CategoryTypes group={group} switchable={canChange} onSwitch={onSwitch} />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The types of one category, each with its example before and after: an open row's body. */
export function CategoryTypes({
  group,
  switchable,
  onSwitch,
}: {
  group: TypeGroup;
  switchable: boolean;
  onSwitch: (type: PiiType, on: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-1" data-pii-category={group.id}>
      {group.types.map((type) => (
        <div
          key={type.id}
          data-pii-type={type.id}
          data-checked={type.checked ? "" : undefined}
          className="flex flex-col gap-0.5 py-1"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Checkbox
              label={type.label}
              checked={type.checked}
              disabled={!switchable}
              onCheckedChange={(on) => onSwitch(type.id, on)}
            />
            {type.badge ? <Badge>{type.badge}</Badge> : null}
          </div>
          <p className="min-w-0 truncate pl-6 font-mono text-xs text-fg-muted">
            <span>{type.original}</span>
            <span aria-hidden className="px-1.5 text-fg-faint">
              →
            </span>
            <span className="sr-only"> is stored as </span>
            <span className="text-fg">{type.masked}</span>
          </p>
        </div>
      ))}
    </div>
  );
}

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
    (masks && lines.some((line) => line.problem !== null)) ||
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

      <Dialog open={editing !== null} onOpenChange={(next) => (next ? null : close())}>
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
                    // the table shows it, with its problem if it has one.
                    const draft =
                      adding.trim() === "" ? editing.draft : withLines(editing.draft, adding);
                    if (draft !== editing.draft) {
                      setAdding("");
                      setEditing({ ...editing, draft });
                      if (masks && draftLines(draft).some((line) => line.problem)) return;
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
                  description={`What a value becomes: [${labelOf(editing.draft.label) || "LABEL"}]. Letters, digits and _.`}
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
                onValue={(from, to) => edit((draft) => withLineValue(draft, from, to))}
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
  onValue: (from: string, to: string) => void;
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
              data-pii-line={masks ? line.kind : "allow"}
              className="flex flex-col gap-1 px-2 py-1.5"
            >
              <div className="flex items-center gap-2">
                <LineValue value={line.value} onValue={(to) => onValue(line.value, to)} />
                {masks ? (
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
              {masks && line.problem ? (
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

/** One value of the table, changed in place: it is read again when the reader leaves the box. */
function LineValue({ value, onValue }: { value: string; onValue: (to: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <Input
      aria-label={`Value ${value}`}
      className="min-w-0 flex-1 font-mono text-xs"
      value={text}
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => setText(event.currentTarget.value)}
      onBlur={() => onValue(text)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onValue(text);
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
