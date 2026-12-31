import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import type { RatelYaml } from "../domain/config";
import { sandboxRuns } from "../schema";
import {
  DEPLOYMENT,
  describeLocalDocker,
  EVIL_PARAM,
  listed,
  MARKERS,
  setup,
} from "./local-docker-suite";
import { CONFIG, PROJECT_ID } from "./support";

/** A pushed image in both run modes, on the local Docker provider (`local-docker-suite.ts`). */

const COMMAND_CONFIG = {
  ...CONFIG,
  run: { mode: "command", command: ["sh", "/agent/answer.sh"], timeoutSeconds: 60 },
} satisfies RatelYaml;

describeLocalDocker((e2e) => {
  test("a pushed image gets ready, runs in HTTP and command mode, reuses its VM and cleans up", {
    timeout: 600_000,
  }, async () => {
    const { provider, bundle, checked, starts, snapshots } = e2e;
    const t = await setup(e2e);
    const http = await t.version(CONFIG, bundle);
    await t.ready(http);
    const ready = await t.versions.get(PROJECT_ID, http);
    assert.equal(ready?.status, "ready", ready?.reason ?? "");
    assert.equal(ready?.smoke?.ok, true);
    snapshots.push(ready?.imageRef ?? "");
    // The snapshot comes from a prepare VM; the smoke check runs in a second VM from it.
    assert.deepEqual(starts, [
      { purpose: "prepare", fromSnapshot: undefined, keepSnapshots: true },
      { purpose: "smoke", fromSnapshot: ready?.imageRef, keepSnapshots: false },
    ]);
    assert.equal(listed(["ps", "-a", "--filter", `label=ratel-deployment=${DEPLOYMENT}`]), "");
    assert.deepEqual(
      (ready?.smoke as { output: { echo: { input: unknown } } } | undefined)?.output.echo.input,
      CONFIG.input.example,
    );

    const first = await t.run(http, { params: { model: EVIL_PARAM } });
    assert.equal(first.status, "completed", `${first.errorCode}: ${first.reason}`);
    const output = first.response?.output as {
      echo: { params: Record<string, unknown> };
      secretSet: boolean;
    };
    assert.equal(output.echo.params.model, EVIL_PARAM);
    assert.equal(output.secretSet, true);
    const second = await t.run(http, {});
    assert.equal(second.status, "completed", `${second.errorCode}: ${second.reason}`);
    assert.equal(second.vmId, first.vmId, "the second run reuses the VM of the first");
    assert.equal(second.instanceRef, first.instanceRef);

    const command = await t.version(COMMAND_CONFIG, bundle);
    await t.ready(command);
    snapshots.push((await t.versions.get(PROJECT_ID, command))?.imageRef ?? "");
    const third = await t.run(command, { params: { model: EVIL_PARAM } });
    assert.equal(third.status, "completed", `${third.errorCode}: ${third.reason}`);
    assert.equal((third.response?.output as { agent: string } | undefined)?.agent, "e2e");

    // The commands that read the memory work in a real VM: a small HTTP agent gives its place back.
    const answered = await t.db
      .select({ id: sandboxRuns.id, at: sandboxRuns.answeredAt })
      .from(sandboxRuns);
    const gave = answered.filter(({ at }: { at: Date | null }) => at !== null);
    assert.deepEqual(gave.map(({ id }: { id: string }) => id).sort(), [first.id, second.id].sort());

    // No run container, volume or file stays in a run VM.
    for (const vmRef of new Set([first.instanceRef, third.instanceRef])) {
      const left = await provider.exec(vmRef ?? "", {
        command: "docker ps -aq; docker volume ls -q; ls -1d /tmp/ratel-run-* 2>/dev/null; true",
        timeoutS: 60,
      });
      assert.equal(left.stdout.trim(), "", `left in ${vmRef}`);
    }
    for (const vm of await provider.listVms({})) await provider.deleteVm(vm.vmRef);
    assert.equal(listed(["ps", "-a", "--filter", `label=ratel-deployment=${DEPLOYMENT}`]), "");
    assert.deepEqual(
      checked.filter((vm) => vm.markers),
      [],
    );
    for (const marker of MARKERS) assert.equal(existsSync(marker), false, marker);
  });
});
