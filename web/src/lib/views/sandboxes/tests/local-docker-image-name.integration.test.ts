import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { describeLocalDocker, EVIL_PARAM, MARKERS, run, setup } from "./local-docker-suite";
import { CONFIG, PROJECT_ID } from "./support";

/** A pushed image with a hostile name, on the local Docker provider (`local-docker-suite.ts`). */

const EVIL_TAG = "evil$(touch /tmp/pwned-tag);`touch /tmp/pwned`:x";

describeLocalDocker((e2e) => {
  test("an image whose name holds shell characters runs or is refused, and nothing is injected", {
    timeout: 300_000,
  }, async () => {
    const { provider, work, bundle, checked, snapshots } = e2e;
    const t = await setup(e2e);
    const renamed = renameImage(bundle, EVIL_TAG, work);
    const version = await t.version(CONFIG, renamed);
    const searched = checked.length;
    const built = await t.build(version);
    const read = await t.versions.get(PROJECT_ID, version);
    if (built.status === "ready") {
      snapshots.push(read?.imageRef ?? "");
      const done = await t.run(version, { params: { model: EVIL_PARAM } });
      assert.equal(done.status, "completed", `${done.errorCode}: ${done.reason}`);
      for (const vm of await provider.listVms({})) await provider.deleteVm(vm.vmRef);
    } else {
      assert.equal(read?.status, "failed");
    }
    assert.ok(checked.length > searched, "the VMs were searched");
    assert.deepEqual(
      checked.filter((vm) => vm.markers),
      [],
    );
    for (const marker of MARKERS) assert.equal(existsSync(marker), false, marker);
  });
});

/** The tarball of `docker save` with the image named `name` in its manifests. */
function renameImage(tarball: Buffer, name: string, work: string): Buffer {
  const dir = mkdtempSync(join(work, "renamed-"));
  writeFileSync(join(dir, "in.tar"), tarball);
  const tree = join(dir, "tree");
  mkdirSync(tree);
  run("tar", ["-xf", join(dir, "in.tar"), "-C", tree]);
  const manifestPath = join(tree, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Array<{ RepoTags?: string[] }>;
  for (const entry of manifest) entry.RepoTags = [name];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const indexPath = join(tree, "index.json");
  if (existsSync(indexPath)) {
    const index = JSON.parse(readFileSync(indexPath, "utf8")) as {
      manifests?: Array<{ annotations?: Record<string, string> }>;
    };
    for (const entry of index.manifests ?? []) {
      entry.annotations = {
        ...entry.annotations,
        "io.containerd.image.name": `docker.io/library/${name}`,
        "org.opencontainers.image.ref.name": name.slice(name.lastIndexOf(":") + 1),
      };
    }
    writeFileSync(indexPath, JSON.stringify(index));
  }
  run("tar", ["-cf", join(dir, "out.tar"), "-C", tree, "."]);
  return readFileSync(join(dir, "out.tar"));
}
