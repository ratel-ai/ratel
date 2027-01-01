import assert from "node:assert/strict";
import { test } from "node:test";
import { fitsInVm } from "./vm-memory";

const MB = 1024 * 1024;

/** What the VM reports, with the figures in MB. A figure that is null is missing. */
function report(over: Record<string, number | string | null> = {}): string {
  const figures = {
    kill_first: "1000",
    available_kb: 3400,
    own_peak: 100,
    highest_peak: 100,
    ...over,
  };
  return Object.entries(figures)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => {
      if (typeof value === "string") return `${key} ${value}`;
      return `${key} ${(value as number) * (key.endsWith("_kb") ? 1024 : MB)}`;
    })
    .join("\n");
}

for (const { name, over, fits } of [
  { name: "a light agent in a VM of 4 GB", over: {}, fits: true },
  {
    name: "an agent of 700 MB in a VM of 4 GB",
    over: { available_kb: 1000, own_peak: 700, highest_peak: 700 },
    fits: false,
  },
  {
    name: "a light run after a heavy run of the same VM",
    over: { available_kb: 2800, highest_peak: 700 },
    fits: false,
  },
  { name: "exactly four containers and the reserve", over: { available_kb: 1168 }, fits: true },
  { name: "one MB less than that", over: { available_kb: 1167 }, fits: false },
  {
    name: "the same limit to the byte",
    over: { vm_limit: String(1168 * MB), vm_used: 0, vm_cache: 0 },
    fits: true,
  },
  {
    name: "one byte less than that",
    over: { vm_limit: String(1168 * MB - 1), vm_used: 0, vm_cache: 0 },
    fits: false,
  },
  {
    name: "a VM with a memory limit of its own that is nearly full",
    over: { available_kb: 10_000, vm_limit: 4096, vm_used: 3700, vm_cache: 100 },
    fits: false,
  },
  {
    name: "a VM with a memory limit of its own, full of file cache",
    over: { available_kb: 10_000, vm_limit: 4096, vm_used: 3700, vm_cache: 3000 },
    fits: true,
  },
  { name: "a VM whose limit is not set", over: { vm_limit: "max", vm_used: 3700 }, fits: true },
  { name: "the kernel does not end this container first", over: { kill_first: "0" }, fits: false },
  { name: "no kill order reported", over: { kill_first: null }, fits: false },
  { name: "no free memory reported", over: { available_kb: null }, fits: false },
  { name: "no peak of this container", over: { own_peak: null }, fits: false },
  { name: "no highest peak", over: { highest_peak: null }, fits: false },
  { name: "a limit with no use", over: { vm_limit: 4096 }, fits: false },
  { name: "a figure that is no number", over: { own_peak: "cat: error" }, fits: false },
]) {
  test(`${fits ? "room" : "no room"} for four more containers: ${name}`, () => {
    assert.equal(fitsInVm(4, report(over)), fits);
  });
}

test("no report is no room", () => {
  assert.equal(fitsInVm(4, ""), false);
});
