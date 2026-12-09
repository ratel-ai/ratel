"use client";

import { Switch } from "@ratel/design-system/checkbox";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { setRatelCloudSimulatedAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";

/** One project's `Use Ratel Cloud for simulated sandboxes`, as a switch that saves at once. */
export function RatelCloudProjectSwitch({
  projectId,
  projectName,
  on,
  canWrite,
}: {
  projectId: string;
  projectName: string;
  on: boolean;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  const [saving, setSaving] = useState(false);

  async function change(next: boolean) {
    setSaving(true);
    setChecked(next);
    try {
      const result = await setRatelCloudSimulatedAction(projectId, next);
      if (!result.ok) {
        setChecked(!next);
        toast({ title: "That did not work", description: result.error, tone: "danger" });
        return;
      }
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Switch
      label={projectName}
      checked={checked}
      disabled={!canWrite || saving}
      onCheckedChange={change}
    />
  );
}
