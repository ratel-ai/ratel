"use client";

import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ModelRecord, PromptRecord } from "@/lib/catalog/agent-config/serialize";
import type { ModelsPageData } from "@/lib/views/agent-config/load";
import { ConfigActions, type ConfigTransition } from "./ConfigActions";
import { ModelDetail, PromptDetail } from "./ConfigDetail";
import { moveItem } from "./client";

export interface AgentConfigData {
  prompts: PromptRecord[];
  models: ModelsPageData;
}

/**
 * A prompt or a model in the Catalog home's right pane: the same detail as its Panel, with
 * publish and archive in place and Edit on its own page, as a skill's pane does.
 */
export function AgentConfigPane({
  projectId,
  now,
  kind,
  record,
  data,
}: {
  projectId: string;
  now: string;
  kind: "prompt" | "model";
  record: PromptRecord | ModelRecord;
  data: AgentConfigData;
}) {
  const router = useRouter();
  const [moved, setMoved] = useState<PromptRecord | ModelRecord | null>(null);
  const shown = moved && moved.id === record.id && moved.version > record.version ? moved : record;
  const root = `/project/${encodeURIComponent(projectId)}/catalogs/${kind}s`;

  async function transition(next: ConfigTransition) {
    const result = await moveItem<PromptRecord | ModelRecord>(
      kind,
      projectId,
      shown.id,
      next,
      shown.version,
    );
    if (!result.ok) {
      toast({
        title: next === "publish" ? `Couldn't publish the ${kind}` : `Couldn't archive the ${kind}`,
        description: result.message,
        tone: "danger",
      });
      return;
    }
    setMoved(result.data);
    toast({
      title:
        next === "publish"
          ? `${kind === "prompt" ? "Prompt" : "Model"} published`
          : `${kind === "prompt" ? "Prompt" : "Model"} archived`,
      description: result.data.name,
      tone: "success",
    });
    router.refresh();
  }

  const actions = (
    <ConfigActions
      noun={kind}
      name={shown.name}
      status={shown.status}
      onTransition={(next) => void transition(next)}
      editHref={`${root}?peek=${encodeURIComponent(shown.id)}&edit=1`}
    />
  );
  if (kind === "prompt") {
    return (
      <PromptDetail prompt={shown as PromptRecord} now={now} layout="pane" actions={actions} />
    );
  }
  const model = shown as ModelRecord;
  return (
    <ModelDetail
      model={model}
      now={now}
      layout="pane"
      price={data.models.prices[model.model] ?? null}
      seen={data.models.seen.find((option) => option.model === model.model) ?? null}
      actions={actions}
    />
  );
}
