"use client";

import { CodeBlock } from "@ratel/design-system/code";
import { Field, Input } from "@ratel/design-system/input";
import { Info } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { renderPrompt } from "@/lib/catalog/agent-config/domain";
import type { ModelRecord, PromptRecord } from "@/lib/catalog/agent-config/serialize";
import { fmtDateTime, fmtExact, fmtRelative, plural } from "@/lib/console/catalog/format";
import type { PricePerMillion, SeenModelOption } from "@/lib/views/agent-config/load";
import { providerLabel } from "@/lib/views/agent-config/providers";
import { SkillStatusDot } from "../ProvenanceBadge";
import { PromptText } from "./PromptText";
import { modelSnippets, promptSnippets } from "./snippets";

/**
 * One prompt or one model, as the Catalog home's pane and the Prompts and Models Panels show it:
 * what the agent gets, how the code reads it, and its lifecycle. Laid out as the tool and skill
 * detail (`CatalogItemDetail`): a heading in a pane, small labelled sections, quiet meta.
 */

export type DetailLayout = "pane" | "panel";

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div>
        <h3 id={id} className="text-xs font-medium text-fg-muted">
          {title}
        </h3>
        {hint ? <p className="text-xs text-fg-subtle">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Heading({
  layout,
  name,
  record,
  kindLabel,
  now,
  actions,
}: {
  layout: DetailLayout;
  name: string;
  record: PromptRecord | ModelRecord;
  kindLabel: string;
  now: string;
  actions?: ReactNode;
}) {
  const meta = [
    kindLabel,
    `version ${fmtExact(record.version)}`,
    `changed ${fmtRelative(record.updatedAt, now)}`,
  ].join(" · ");
  if (layout === "panel") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <SkillStatusDot status={record.status} />
        <span className="text-xs text-fg-subtle">{meta}</span>
      </div>
    );
  }
  return (
    <header className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 truncate font-mono text-sm font-semibold text-fg">{name}</h2>
        <SkillStatusDot status={record.status} />
        {actions ? <div className="ml-auto flex items-center gap-1">{actions}</div> : null}
      </div>
      <p className="text-xs text-fg-subtle">{meta}</p>
    </header>
  );
}

function ServedNote({ status, noun }: { status: PromptRecord["status"]; noun: string }) {
  const words =
    status === "published"
      ? `Published: agents that read it through the SDK get this ${noun} on their next check.`
      : status === "draft"
        ? `A draft: the SDK does not serve it yet. Agents use the fallback in their code until you publish it.`
        : `Archived: the SDK no longer serves it. Agents use the fallback in their code.`;
  return (
    <p role="note" className="flex items-start gap-1.5 text-xs text-fg-subtle">
      <Info aria-hidden strokeWidth={1.5} className="mt-px size-3.5 shrink-0 text-info" />
      <span>{words}</span>
    </p>
  );
}

function Dates({ record, now }: { record: PromptRecord | ModelRecord; now: string }) {
  const rows: [string, string | null][] = [
    ["Created", record.createdAt],
    ["Changed", record.updatedAt],
    ["Published", record.publishedAt],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-xs">
      {rows.map(([label, at]) => (
        <div key={label} className="contents">
          <dt className="text-fg-subtle">{label}</dt>
          <dd className="text-fg-muted">
            {at ? (
              <time dateTime={at} title={fmtDateTime(at)}>
                {fmtRelative(at, now)}
              </time>
            ) : (
              "Never"
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Fill the variables to read the prompt as one turn would. */
function TryVariables({ text, variables }: { text: string; variables: readonly string[] }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
  const rendered = renderPrompt(text, filled);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {variables.map((name) => (
          <Field key={name} label={<span className="font-mono">{name}</span>}>
            {(control) => (
              <Input
                {...control}
                value={values[name] ?? ""}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setValues((current) => ({ ...current, [name]: value }));
                }}
                placeholder={`A value for ${name}`}
              />
            )}
          </Field>
        ))}
      </div>
      <PromptText text={rendered.text} />
      <p className="text-xs text-fg-subtle">
        {rendered.missing.length === 0
          ? "Every variable has a value."
          : rendered.missing.length === 1
            ? "1 variable without a value stays as written."
            : `${plural(rendered.missing.length, "variable")} without a value stay as written.`}
      </p>
    </div>
  );
}

export function PromptDetail({
  prompt,
  now,
  layout,
  actions,
}: {
  prompt: PromptRecord;
  now: string;
  layout: DetailLayout;
  actions?: ReactNode;
}) {
  return (
    <article data-catalog-item={`prompt:${prompt.id}`} className="flex flex-col gap-6">
      <Heading
        layout={layout}
        name={prompt.name}
        record={prompt}
        kindLabel="Prompt"
        now={now}
        actions={actions}
      />
      <ServedNote status={prompt.status} noun="prompt" />
      {prompt.description ? (
        <Section title="What it is for">
          <p className="text-sm whitespace-pre-wrap text-fg">{prompt.description}</p>
        </Section>
      ) : null}
      <Section title="Text" hint="What the model reads, with each variable marked.">
        <PromptText text={prompt.text} />
      </Section>
      {prompt.variables.length > 0 ? (
        <Section
          title="Try the variables"
          hint="Your agent fills them on each turn. Type values to read the prompt as it would."
        >
          <TryVariables key={prompt.id} text={prompt.text} variables={prompt.variables} />
        </Section>
      ) : null}
      <Section
        title="Use it in your agent"
        hint="The SDK fetches published prompts at start and checks for changes every few minutes. The fallback is the prompt in your code."
      >
        <CodeBlock samples={promptSnippets(prompt.name, prompt.variables)} />
      </Section>
      <Dates record={prompt} now={now} />
    </article>
  );
}

function priceLine(price: PricePerMillion | null): string {
  if (!price) return "No price known. Set one in Settings › Model prices.";
  const usd = (value: number) => `$${value.toFixed(value < 1 ? 3 : 2)}`;
  return `${usd(price.input)} in · ${usd(price.output)} out, per 1M tokens`;
}

export function ModelDetail({
  model,
  now,
  layout,
  price,
  seen,
  actions,
}: {
  model: ModelRecord;
  now: string;
  layout: DetailLayout;
  price: PricePerMillion | null;
  /** The project's own calls to this model id in the last 30 days, when any. */
  seen: SeenModelOption | null;
  actions?: ReactNode;
}) {
  const settings = Object.entries(model.settings);
  return (
    <article data-catalog-item={`model:${model.id}`} className="flex flex-col gap-6">
      <Heading
        layout={layout}
        name={model.name}
        record={model}
        kindLabel="Model"
        now={now}
        actions={actions}
      />
      <ServedNote status={model.status} noun="model" />
      {model.description ? (
        <Section title="What it is for">
          <p className="text-sm whitespace-pre-wrap text-fg">{model.description}</p>
        </Section>
      ) : null}
      <Section title="Model">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt className="text-fg-subtle">Provider</dt>
          <dd className="text-fg">{providerLabel(model.provider)}</dd>
          <dt className="text-fg-subtle">Model id</dt>
          <dd className="font-mono text-xs text-fg">{model.model}</dd>
          <dt className="text-fg-subtle">Price</dt>
          <dd className="text-fg-muted">{priceLine(price)}</dd>
          <dt className="text-fg-subtle">In your traces</dt>
          <dd className="text-fg-muted">
            {seen
              ? `${plural(seen.calls, "call")} in the last 30 days`
              : "Not called in the last 30 days"}
          </dd>
        </dl>
      </Section>
      <Section
        title="Settings"
        hint="Passed to the model call as they are. Your code adds the key."
      >
        {settings.length > 0 ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            {settings.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="font-mono text-xs text-fg-subtle">{key}</dt>
                <dd className="font-mono text-xs text-fg">{String(value)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-fg-muted">None: the call uses the provider's defaults.</p>
        )}
      </Section>
      <Section
        title="Use it in your agent"
        hint="The SDK fetches published models at start and checks for changes every few minutes. The fallback is the model in your code."
      >
        <CodeBlock samples={modelSnippets(model.name, model.provider, model.model)} />
      </Section>
      <Dates record={model} now={now} />
    </article>
  );
}
