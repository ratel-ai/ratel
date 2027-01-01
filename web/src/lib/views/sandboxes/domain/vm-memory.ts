const MB = 1024 * 1024;
/**
 * Free memory that no container may count on. The VM service keeps 512 MB of each VM for itself, and
 * `/proc/meminfo` can show them as free. Docker needs the rest, some for each container.
 */
const RESERVE_BYTES = (512 + 256) * MB;

/**
 * True when `containers` more containers fit in the memory of the VM, by the report that
 * `container-run.ts` reads: one `<name> <number>` on each line.
 *
 * The size of a container is the highest peak that the VM has seen, not its use now: the containers
 * that work can still grow to it. For a run that gives its place back, `containers` is the number of
 * places. At most so many containers work at the same time, and a container that stops does not
 * grow. So this much free memory is enough for all of them, whatever starts next. A figure that is
 * missing is no room. `kill_first` is 1000 when the kernel ends this container before one that
 * works: without that order, no other container starts next to it.
 */
export function fitsInVm(containers: number, report: string): boolean {
  const figures = new Map(report.split("\n").map((line) => line.trim().split(" ", 2) as Figure));
  const bytes = (name: string) => {
    const value = figures.get(name);
    return value && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  };
  if (figures.get("kill_first") !== "1000") return false;
  let free = bytes("available_kb") * 1024;
  // A VM that is itself a container has a limit of its own, and /proc/meminfo does not show it.
  const limit = figures.get("vm_limit");
  if (limit !== undefined && limit !== "max") {
    free = Math.min(free, bytes("vm_limit") - bytes("vm_used") + bytes("vm_cache"));
  }
  const size = Math.max(bytes("own_peak"), bytes("highest_peak"));
  // A missing figure is NaN, and each comparison with it is false.
  return free >= containers * size + RESERVE_BYTES;
}

type Figure = [name: string, value: string | undefined];
