"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { ChevronRight } from "lucide-react";
import { useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import type { PiiGroup, PiiType } from "@/lib/ingest/pii/catalogue";
import { CUSTOM_LIMITS, labelProblem, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  draftOf,
  labelOf,
  markTitle,
  misplacedPattern,
  NEW_RULE,
  type PageState,
  PII_FREE_TEXT_NOTE,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  PREVIEW_SAMPLE,
  pageSettings,
  pageStateOf,
  patternRefused,
  patternSpeedHint,
  previewOf,
  RULE_KINDS,
  RULES_EMPTY,
  RULES_LIMIT_NOTE,
  RULES_PLAIN,
  RULES_TITLE,
  type RuleDraft,
  resetTemplate,
  ruleSummary,
  rulesJson,
  rulesOfJson,
  sameSettings,
  settingsOfPage,
  type TypeGroup,
  testRule,
  typeGroups,
  withGroup,
  withoutRule,
  withRule,
  withType,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-6";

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
        {state.enabled ? (
          <Callout title={PII_NEW_DATA_TITLE} className="max-w-3xl">
            <p>{PII_NEW_DATA_NOTE}</p>
            <p>{PII_FREE_TEXT_NOTE}</p>
          </Callout>
        ) : null}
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
      <div className="flex flex-wrap items-center gap-3">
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
              {expanded ? (
                <div id={panel} className="border-t border-line bg-raised/40 py-1 pr-3 pl-10">
                  <CategoryTypes group={group} switchable={canChange} onSwitch={onSwitch} />
                </div>
              ) : null}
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
 * The project's own rules: a row each, an editor in a dialog, and the whole list as JSON to copy
 * or paste. A change here is kept by the page's Save, like a switch.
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
  const [editing, setEditing] = useState<{ index: number | null; draft: RuleDraft } | null>(null);
  const [sample, setSample] = useState("");
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const full = rules.length >= CUSTOM_LIMITS.rules;
  const kind = RULE_KINDS.find((item) => item.value === editing?.draft.kind) ?? RULE_KINDS[0];
  const draft = (next: Partial<RuleDraft>) =>
    editing && setEditing({ ...editing, draft: { ...editing.draft, ...next } });
  const pattern = editing
    ? misplacedPattern(editing.draft.kind, editing.draft.values.split("\n"))
    : null;
  const speed = editing
    ? patternSpeedHint(editing.draft.kind, editing.draft.values.split("\n"))
    : null;
  const close = () => {
    setEditing(null);
    setJson(null);
    setError(null);
    setSample("");
  };

  return (
    <div className="flex max-w-3xl flex-col gap-3" data-pii-rules={rules.length}>
      <RuleGuide />
      {rules.length === 0 ? (
        <p className="text-ui text-fg-muted">{RULES_EMPTY}</p>
      ) : (
        <div className="flex flex-col divide-y divide-line rounded-md border border-line">
          {rules.map((rule, index) => {
            const line = ruleSummary(rule);
            return (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: a rule has no id; its place is its key.
                key={index}
                data-pii-rule={rule.kind}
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
                      onClick={() => setEditing({ index, draft: draftOf(rule) })}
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
            onClick={() => setEditing({ index: null, draft: NEW_RULE })}
          >
            Add rule
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" onClick={() => setJson(rulesJson(rules))}>
          {canChange ? "Edit as JSON" : "View as JSON"}
        </Button>
      </div>
      <p className="text-xs text-fg-subtle">{RULES_LIMIT_NOTE}</p>

      <Dialog open={editing !== null} onOpenChange={(next) => (next ? null : close())}>
        {editing ? (
          <DialogContent
            title={editing.index === null ? "Add a rule" : "Edit the rule"}
            className="w-[min(36rem,calc(100vw-2rem))]"
            footer={
              <>
                <Button type="button" variant="ghost" onClick={close}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={pattern !== null}
                  onClick={() => {
                    const next = withRule(rules, editing.index, editing.draft);
                    if (!next.ok) return setError(next.error);
                    onChange(next.rules);
                    close();
                  }}
                >
                  {editing.index === null ? "Add" : "Apply"}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-4" data-pii-rule-editor>
              <Field label="Kind" description={kind.note}>
                {(control) => (
                  <Select
                    {...control}
                    options={RULE_KINDS.map(({ value, label }) => ({ value, label }))}
                    value={editing.draft.kind}
                    onValueChange={(value) => draft({ kind: value as RuleDraft["kind"] })}
                  />
                )}
              </Field>
              {editing.draft.kind === "allow" ? null : (
                <Field
                  label="Label"
                  description={`What the value becomes: [${labelOf(editing.draft.label) || "LABEL"}]. Letters, digits and _.`}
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
                      maxLength={CUSTOM_LIMITS.labelChars + 8}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="POLICY_NUMBER"
                      onChange={(event) => draft({ label: event.currentTarget.value })}
                    />
                  )}
                </Field>
              )}
              <Field
                label="Values"
                description={
                  editing.draft.kind === "patterns"
                    ? `${kind.format} One per line.${speed ? ` ${speed}` : ""}`
                    : `${kind.format} One per line. For a regex, choose the kind Patterns.`
                }
                error={
                  pattern !== null ? (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1" data-misplaced>
                      <span>{patternRefused(pattern)}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => draft({ kind: "patterns" })}
                      >
                        Use as a pattern
                      </Button>
                    </span>
                  ) : (
                    error
                  )
                }
              >
                {(control) => (
                  <Textarea
                    {...control}
                    className="min-h-28 font-mono text-xs"
                    value={editing.draft.values}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      editing.draft.kind === "fields"
                        ? "policy_number\n*_policy_id"
                        : editing.draft.kind === "patterns"
                          ? "rtl_[0-9]{12}\nORD-[0-9]{5}"
                          : kind.example.value
                    }
                    onChange={(event) => draft({ values: event.currentTarget.value })}
                  />
                )}
              </Field>
              <RuleTester
                draft={editing.draft}
                selection={selection}
                text={sample}
                onText={setSample}
                placeholder={kind.sample}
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
                      if (!next.ok) return setError(next.error);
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
            <Field label="Rules" error={error}>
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
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

/** What a rule can be, before the list: the three kinds, what to write, and an example each. */
export function RuleGuide() {
  return (
    <div className="flex flex-col gap-2" data-pii-rule-guide>
      <p className="text-ui text-fg">{RULES_PLAIN}</p>
      <div className="overflow-x-auto rounded-md border border-line">
        <table className="w-full text-left text-ui">
          <thead className="text-xs text-fg-subtle">
            <tr className="border-b border-line">
              <th className="px-3 py-1.5 font-medium">Kind</th>
              <th className="px-3 py-1.5 font-medium">What to write</th>
              <th className="px-3 py-1.5 font-medium">Example</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {RULE_KINDS.map((kind) => (
              <tr key={kind.value} data-pii-rule-kind={kind.value} className="align-top">
                <td className="px-3 py-2 whitespace-nowrap text-fg">{kind.label}</td>
                <td className="px-3 py-2 text-fg-muted">
                  {kind.note} {kind.format}
                </td>
                <td className="px-3 py-2 font-mono text-xs">
                  <span className="text-fg">{kind.example.value}</span>
                  <span className="block text-fg-muted">
                    {kind.example.before}
                    <span aria-hidden className="px-1.5 text-fg-faint">
                      →
                    </span>
                    <span className="sr-only"> becomes </span>
                    <span className="text-fg">{kind.example.after}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
  const pattern = misplacedPattern(draft.kind, draft.values.split("\n"));
  const result =
    text.trim() === ""
      ? null
      : pattern !== null
        ? { ok: false as const, error: "Choose the kind Patterns above to test this regex." }
        : draft.values
              .split("\n")
              .some((value) => value.trim() !== "" && value.trim() === text.trim())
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
