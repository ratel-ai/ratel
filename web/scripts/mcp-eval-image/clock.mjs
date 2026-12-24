// The clock of an eval image, for Node: moves `Date` by EVAL_CLOCK_OFFSET_S seconds (`databases.sh` sets
// it, and gives Postgres the same offset). Only the `Date` of JavaScript moves: TLS keeps the real
// time, so the certificate of a model API stays valid. Timers and `performance` do not change.
const offsetMs = Number(process.env.EVAL_CLOCK_OFFSET_S ?? 0) * 1000;
if (!Number.isFinite(offsetMs)) throw new Error("EVAL_CLOCK_OFFSET_S must be a number of seconds.");

if (offsetMs !== 0) {
  const RealDate = Date;
  const now = () => RealDate.now() + offsetMs;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget),
    apply: () => new RealDate(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
}
