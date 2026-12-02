import { RQL_LIMITS } from "./limits";

/**
 * Caps the RQL queries one project runs at the same time, in this process. `enter` gives the
 * function that frees the place, or `undefined` when the project has no free place. `wait` queues
 * for a place up to `waitMs`, in the order of the calls, and gives `undefined` when none came free:
 * a dashboard that reads more queries than the cap waits for its own places instead of failing.
 */
export interface RqlGate {
  enter(projectId: string): (() => void) | undefined;
  wait(projectId: string, waitMs: number): Promise<(() => void) | undefined>;
}

export function createRqlGate(max: number = RQL_LIMITS.parallelQueriesPerProject): RqlGate {
  const running = new Map<string, number>();
  const waiting = new Map<string, (() => void)[]>();

  const enter = (projectId: string): (() => void) | undefined => {
    const count = running.get(projectId) ?? 0;
    if (count >= max) return undefined;
    running.set(projectId, count + 1);
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const left = (running.get(projectId) ?? 1) - 1;
      if (left === 0) running.delete(projectId);
      else running.set(projectId, left);
      waiting.get(projectId)?.shift()?.();
    };
  };

  return {
    enter: (projectId) =>
      (waiting.get(projectId)?.length ?? 0) > 0 ? undefined : enter(projectId),
    wait(projectId, waitMs) {
      if ((waiting.get(projectId)?.length ?? 0) === 0) {
        const leave = enter(projectId);
        if (leave) return Promise.resolve(leave);
      }
      return new Promise((resolve) => {
        const queue = waiting.get(projectId) ?? [];
        waiting.set(projectId, queue);
        const wake = () => {
          clearTimeout(timer);
          if (queue.length === 0) waiting.delete(projectId);
          resolve(enter(projectId));
        };
        const timer = setTimeout(() => {
          const at = queue.indexOf(wake);
          if (at >= 0) queue.splice(at, 1);
          if (queue.length === 0) waiting.delete(projectId);
          resolve(undefined);
        }, waitMs);
        queue.push(wake);
      });
    },
  };
}

/** Who asks for a place of the RQL pool. An alert rule's query takes a place of the alert kind. */
export interface RqlPlaceOwner {
  organizationId: string;
  projectId: string;
  alert?: boolean;
}

/** The caps of the places: `total` is the connections of the RQL pool. */
export interface RqlPlaceCaps {
  total: number;
  perOrganization: number;
  alertsPerOrganization: number;
}

/**
 * The places of the RQL pool, for all organizations together, in this process. A run holds one
 * from before its connection to its end, so the runs that hold a place never wait for a
 * connection. One organization holds `perOrganization` places at most, and `alertsPerOrganization`
 * more for its alert rules: fewer than `total`, so at least one place stays for the other organizations.
 *
 * `wait` gives the function that frees the place, or `undefined` when none came free in `waitMs`.
 * A free place goes to the waiting caller whose organization holds the fewest places; among equal
 * organizations, to the one served longest ago; in one organization, to the project that holds the
 * fewest, then in the order of the calls. So the organizations, and the projects of one, take
 * their places in turns, however many callers of one of them wait.
 */
export interface RqlPlaces {
  wait(owner: RqlPlaceOwner, waitMs: number): Promise<(() => void) | undefined>;
}

export function createRqlPlaces(caps: RqlPlaceCaps): RqlPlaces {
  interface Waiter {
    owner: RqlPlaceOwner;
    take(): void;
  }
  /** The places held: all, then by organization, by kind in an organization, and by project. */
  let total = 0;
  const held = new Map<string, number>();
  const waiting: Waiter[] = [];
  /** The turn each organization last took a place in. */
  const served = new Map<string, number>();
  let turn = 0;

  const organization = ({ organizationId }: RqlPlaceOwner) => `org ${organizationId}`;
  const kind = (owner: RqlPlaceOwner) => `${owner.alert ? "alert" : "run"} ${owner.organizationId}`;
  const project = ({ projectId }: RqlPlaceOwner) => `project ${projectId}`;
  const count = (key: string) => held.get(key) ?? 0;
  const add = (owner: RqlPlaceOwner, by: 1 | -1) => {
    total += by;
    for (const key of [organization(owner), kind(owner), project(owner)]) {
      const next = count(key) + by;
      if (next === 0) held.delete(key);
      else held.set(key, next);
    }
  };
  const free = (owner: RqlPlaceOwner) =>
    total < caps.total &&
    count(kind(owner)) < (owner.alert ? caps.alertsPerOrganization : caps.perOrganization);
  /** The order of the turns: the smaller rank is served first. */
  const rank = (owner: RqlPlaceOwner) => [
    count(organization(owner)),
    served.get(owner.organizationId) ?? 0,
    count(project(owner)),
  ];
  const before = (a: number[], b: number[]) => {
    const at = a.findIndex((value, i) => value !== b[i]);
    return at >= 0 && a[at] < b[at];
  };

  /** Gives each free place to the waiting caller whose turn it is. */
  const serve = () => {
    for (;;) {
      let next: Waiter | undefined;
      for (const waiter of waiting) {
        if (!free(waiter.owner)) continue;
        if (!next || before(rank(waiter.owner), rank(next.owner))) next = waiter;
      }
      if (!next) return;
      next.take();
    }
  };

  const leaveOf = (owner: RqlPlaceOwner) => {
    let left = false;
    return () => {
      if (left) return;
      left = true;
      add(owner, -1);
      const idle =
        count(organization(owner)) === 0 &&
        !waiting.some((waiter) => waiter.owner.organizationId === owner.organizationId);
      if (idle) served.delete(owner.organizationId);
      serve();
    };
  };

  return {
    wait(owner, waitMs) {
      return new Promise((resolve) => {
        const waiter: Waiter = {
          owner,
          take() {
            clearTimeout(timer);
            waiting.splice(waiting.indexOf(waiter), 1);
            add(owner, 1);
            served.set(owner.organizationId, ++turn);
            resolve(leaveOf(owner));
          },
        };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(waiter), 1);
          resolve(undefined);
        }, waitMs);
        waiting.push(waiter);
        serve();
      });
    },
  };
}
