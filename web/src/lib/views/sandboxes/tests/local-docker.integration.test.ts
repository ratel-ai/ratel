import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import type { RatelYaml } from "../domain/config";
import type { SandboxProvider } from "../ports/sandbox-provider";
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

/**
 * Makes the user `user`, in the group `docker`, with a `sudo` that asks for no password. That `sudo`
 * is a script on a bash that starts as root: the real one needs a download, and the VM has none.
 */
const NORMAL_USER = [
  "adduser -D user && addgroup user docker",
  "cp /bin/bash /opt/root-bash && chmod 4755 /opt/root-bash",
  `printf '%s\\n' '#!/bin/sh' '[ "$1" = -n ] && shift' 'exec /opt/root-bash -p -c "$*"' > /usr/local/bin/sudo`,
  "chmod 755 /usr/local/bin/sudo",
].join(" && ");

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

  // A VM of the service runs each command as a normal user, who is in the group `docker` and has sudo.
  test("a VM whose commands do not run as root gives a place back only when its sudo works", {
    timeout: 600_000,
  }, async () => {
    const orders: string[] = [];
    const provider = asNormalUser(e2e.provider, orders);
    const t = await setup({ ...e2e, provider });
    const version = await t.version(CONFIG, e2e.bundle);
    await t.ready(version);
    e2e.snapshots.push((await t.versions.get(PROJECT_ID, version))?.imageRef ?? "");

    const sudo = "/usr/local/bin/sudo";
    for (const { change, order } of [
      // The report then has each figure: a normal user can read them all.
      { change: "true", order: "1000" },
      // A sudo that wants a password waits for it, or fails with `-n`.
      {
        change: `printf '%s\\n' '#!/bin/sh' '[ "$1" = -n ] && exit 1' 'sleep 600' > ${sudo}`,
        order: "0",
      },
      { change: `rm ${sudo}`, order: "0" },
    ]) {
      for (const vm of await provider.listVms({}))
        await e2e.provider.exec(vm.vmRef, { command: change, timeoutS: 30 });
      orders.length = 0;
      const { id, status, reason } = await t.run(version, {});
      assert.equal(status, "completed", `${change}: ${reason}`);
      assert.deepEqual(orders, [order], change);
      const [row] = await t.db.select().from(sandboxRuns).where(eq(sandboxRuns.id, id));
      assert.equal(row?.answeredAt !== null, order === "1000", change);
    }
    assert.equal((await provider.listVms({})).length, 1);
    for (const vm of await provider.listVms({})) await provider.deleteVm(vm.vmRef);
  });
});

/**
 * The provider with a VM that runs each command as the user `user`. `orders` gets the
 * `oom_score_adj` of the container of a run, read as root just before its container stops.
 */
function asNormalUser(root: SandboxProvider, orders: string[]): SandboxProvider {
  const asRoot = async (vmRef: string, command: string) => {
    const ran = await root.exec(vmRef, { command, timeoutS: 90 });
    assert.equal(ran.exitCode, 0, ran.stderr);
    return ran.stdout.trim();
  };
  return {
    ...root,
    async startVm(request) {
      const vm = await root.startVm(request);
      // The snapshot of the prepare VM keeps the user and sudo for the VMs that start from it.
      if (!request.fromSnapshot) {
        await asRoot(vm.vmRef, NORMAL_USER);
      }
      await asRoot(vm.vmRef, "chgrp docker /var/run/docker.sock && chown user /home/user");
      return vm;
    },
    async exec(vmRef, request) {
      const stops = /^docker stop -t \d+ (\S+) /.exec(request.command)?.[1];
      if (stops) {
        const pid = `$(docker inspect -f '{{.State.Pid}}' ${stops})`;
        orders.push(await asRoot(vmRef, `cat /proc/${pid}/oom_score_adj`));
      }
      const command = `exec setpriv --reuid=user --regid=user --init-groups bash -c "$1"`;
      const quoted = `'${request.command.replaceAll("'", `'\\''`)}'`;
      return root.exec(vmRef, {
        ...request,
        command: `HOME=/home/user bash -c ${`'${command}'`} bash ${quoted}`,
      });
    },
    async writeFile(vmRef, request) {
      await root.writeFile(vmRef, request);
      await asRoot(vmRef, `chown user '${request.path}'`);
    },
  };
}
