"use client";

import { Badge } from "@ratel/design-system/badge";
import type { Column } from "@ratel/design-system/data-table";
import type { ModelRecord, PromptRecord } from "@/lib/catalog/agent-config/serialize";
import type { ModelsPageData } from "@/lib/views/agent-config/load";
import { providerLabel, settingsSummary } from "@/lib/views/agent-config/providers";
import { AgentConfigCatalog } from "./AgentConfigCatalog";
import { ModelDetail, PromptDetail } from "./ConfigDetail";
import { ModelEditor } from "./ModelEditor";
import { PromptEditor } from "./PromptEditor";

const PROMPT_COLUMNS: readonly Column<PromptRecord>[] = [
  {
    id: "variables",
    header: "Variables",
    hiddenBelow: "md",
    cell: (prompt) =>
      prompt.variables.length > 0 ? (
        <span className="flex max-w-56 flex-wrap gap-1">
          {prompt.variables.slice(0, 3).map((variable) => (
            <Badge key={variable}>
              <span className="font-mono">{variable}</span>
            </Badge>
          ))}
          {prompt.variables.length > 3 ? (
            <span className="text-xs text-fg-subtle">+{prompt.variables.length - 3}</span>
          ) : null}
        </span>
      ) : (
        <span className="text-fg-subtle">None</span>
      ),
  },
  {
    id: "text",
    header: "Text",
    className: "w-full max-w-0",
    cell: (prompt) => (
      <span className="block truncate text-fg-muted">{prompt.description || prompt.text}</span>
    ),
  },
];

/** `/catalogs/prompts`. */
export function PromptsCatalog({
  projectId,
  now,
  prompts,
}: {
  projectId: string;
  now: string;
  prompts: PromptRecord[];
}) {
  return (
    <AgentConfigCatalog<PromptRecord>
      kind="prompt"
      projectId={projectId}
      now={now}
      records={prompts}
      title="Prompts"
      noun="prompt"
      createSubtitle="Instructions your agent fetches through the SDK."
      emptyDescription="A prompt is the instructions your agent sends the model, such as its system prompt. Keep it here, publish it, and your agent fetches it through the SDK: you change it without a deploy."
      columns={PROMPT_COLUMNS}
      searchText={(prompt) => `${prompt.name} ${prompt.description} ${prompt.text}`}
      renderDetail={(prompt, layout) => <PromptDetail prompt={prompt} now={now} layout={layout} />}
      renderEditor={({ record, ...props }) => (
        <PromptEditor
          key={record ? `${record.id}:${record.version}` : "create"}
          prompt={record}
          {...props}
        />
      )}
    />
  );
}

/** `/catalogs/models`. */
export function ModelsCatalog({
  projectId,
  now,
  data,
}: {
  projectId: string;
  now: string;
  data: ModelsPageData;
}) {
  const seenBy = new Map(data.seen.map((option) => [option.model, option]));
  const columns: readonly Column<ModelRecord>[] = [
    {
      id: "model",
      header: "Model",
      cell: (model) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono text-xs text-fg">{model.model}</span>
          <span className="text-xs text-fg-subtle">{providerLabel(model.provider)}</span>
        </span>
      ),
    },
    {
      id: "settings",
      header: "Settings",
      className: "w-full max-w-0",
      hiddenBelow: "md",
      cell: (model) => (
        <span className="block truncate text-fg-muted">{settingsSummary(model.settings)}</span>
      ),
    },
    {
      id: "price",
      header: "Price in / out",
      align: "right",
      hiddenBelow: "lg",
      className: "whitespace-nowrap",
      cell: (model) => {
        const price = data.prices[model.model] ?? null;
        return price ? (
          <span className="tabular-nums">
            ${price.input} / ${price.output}
          </span>
        ) : (
          <span className="text-fg-subtle">Unknown</span>
        );
      },
    },
  ];
  return (
    <AgentConfigCatalog<ModelRecord>
      kind="model"
      projectId={projectId}
      now={now}
      records={data.models}
      title="Models"
      noun="model"
      createSubtitle="The model and settings your agent fetches through the SDK."
      emptyDescription="A model is the provider, the model id and the settings your agent calls with. Keep it here, publish it, and your agent fetches it through the SDK: you switch models without a deploy. Your code keeps the key."
      columns={columns}
      searchText={(model) => `${model.name} ${model.description} ${model.provider} ${model.model}`}
      renderDetail={(model, layout) => (
        <ModelDetail
          model={model}
          now={now}
          layout={layout}
          price={data.prices[model.model] ?? null}
          seen={seenBy.get(model.model) ?? null}
        />
      )}
      renderEditor={({ record, ...props }) => (
        <ModelEditor
          key={record ? `${record.id}:${record.version}` : "create"}
          model={record}
          seen={data.seen}
          {...props}
        />
      )}
    />
  );
}
