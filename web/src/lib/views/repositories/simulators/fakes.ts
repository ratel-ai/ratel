import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import type { ModelCallRecord } from "@/lib/platform/model-call";
import { argsHash, type Recording } from "./domain/args";
import { createRecordingRedactor } from "./domain/redact";
import type { DailySpend, SimulatorStore, ToolSimulator } from "./ports";
import type { SimulateDeps } from "./simulate";

/** A simulator store in memory, for tests. */
export function inMemorySimulatorStore(
  simulators: ToolSimulator[],
  recordings: Record<string, Recording[]> = {},
): SimulatorStore {
  return {
    async find(projectId, toolName) {
      return simulators.find((s) => s.projectId === projectId && s.toolName === toolName) ?? null;
    },
    async exactRecording(simulatorId, hash) {
      return (recordings[simulatorId] ?? []).find((r) => argsHash(r.args) === hash) ?? null;
    },
    async recentRecordings(simulatorId, limit) {
      return (recordings[simulatorId] ?? []).slice(0, limit);
    },
  };
}

/** A daily spend in memory: the held and spent USD per organization and day. */
export function inMemorySpend(): DailySpend & { usd: Map<string, number> } {
  const usd = new Map<string, number>();
  return {
    usd,
    async hold(organizationId, day, amount, maxUsd) {
      const key = `${organizationId}:${day}`;
      const next = (usd.get(key) ?? 0) + amount;
      if (next > maxUsd) return false;
      usd.set(key, next);
      return true;
    },
    async settle(organizationId, day, heldUsd, spentUsd) {
      const key = `${organizationId}:${day}`;
      usd.set(key, Math.max(0, (usd.get(key) ?? 0) - heldUsd + spentUsd));
    },
  };
}

/** Simulate deps over the fakes; `budgetUsd` null is the core, where Ratel does not pay. */
export function fakeSimulateDeps(
  over: Partial<SimulateDeps> & { budgetUsd?: number | null } = {},
): SimulateDeps & { calls: ModelCallRecord[] } {
  const calls: ModelCallRecord[] = [];
  const { budgetUsd = null, ...rest } = over;
  return {
    calls,
    store: inMemorySimulatorStore([]),
    model: createFakeSimulatorModel(),
    limits: { dailyBudgetUsd: async () => budgetUsd },
    spend: inMemorySpend(),
    redactor: createRecordingRedactor(),
    recordModelCall: (record) => {
      calls.push(record);
    },
    now: () => new Date("2026-11-30T10:00:00Z"),
    ...rest,
  };
}
