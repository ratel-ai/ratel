/**
 * The global state that a unit file must leave as it found it, because the next file in the same
 * process sees it: the environment, the globals, Node's own modules, the process listeners, the
 * working directory and the open servers.
 *
 * It does not see the state inside a module of this repo, for example a cache or a registry.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const MODULES = ["crypto", "dns", "fs", "fs/promises", "http", "https", "os", "path", "timers"];
const PROTOTYPES = [
  "Array",
  "Date",
  "Function",
  "Map",
  "Number",
  "Object",
  "Promise",
  "Set",
  "String",
];

const OBJECTS = [
  ["globalThis", globalThis],
  ["process", process],
  ["console", console],
  ["performance", performance],
  ...["Date", "Intl", "JSON", "Math", "Object", "Promise"].map((name) => [name, globalThis[name]]),
  ...PROTOTYPES.map((name) => [`${name}.prototype`, globalThis[name].prototype]),
  ...["Headers", "Request", "Response"].map((name) => [
    `${name}.prototype`,
    globalThis[name].prototype,
  ]),
  ...MODULES.map((name) => [`node:${name}`, require(`node:${name}`)]),
];

/**
 * Globals that a package adds one time, when it loads. The package does not load again for the next
 * file, so these stay. Only a new global is accepted: a later change of it is a leak.
 */
const SET_ON_LOAD = [
  /^__zod_global(Config|Registry)$/,
  /^Symbol\(@next\/[\w-]+-async-storage@/,
  /^Symbol\(undici\.globalDispatcher\.\d\)$/,
  /^Symbol\(opentelemetry\.js\.api\.1\)$/,
  // The Lambda runtime package of the AWS SDK.
  /^awslambda$/,
  // src/lib/ledger/constants.ts
  /^Symbol\(ratel\.platform\.importedSourceIds\)$/,
  // src/lib/platform/clickhouse/readiness-state.ts
  /^Symbol\(ratel\.clickHouseReadiness\)$/,
  // src/lib/contracts/self-telemetry.ts
  /^Symbol\(ratel\.self-telemetry\.agent-text\)$/,
  // tslib
  /^__(extends|assign|rest|decorate|param|metadata|awaiter|generator|exportStar|createBinding|values|read|spread|spreadArrays|spreadArray|await|asyncGenerator|asyncDelegator|asyncValues|makeTemplateObject|importStar|importDefault|esDecorate|runInitializers|propKey|setFunctionName|classPrivateFieldGet|classPrivateFieldSet|classPrivateFieldIn|addDisposableResource|disposeResources|rewriteRelativeImportExtension)$/,
];

/** `restoreListeners` compares the listeners. Node sets the flags when they are first read. */
const PROCESS_INTERNALS = new Set(["_events", "_eventsCount", "allowedNodeEnvironmentFlags"]);

/** The AI SDK registers the context manager when it loads. Each other entry is a test's provider. */
const OTEL = Symbol.for("opentelemetry.js.api.1");
const OTEL_ON_LOAD = new Set(["version", "context"]);

export function captureGlobalState() {
  return {
    env: { ...process.env },
    cwd: process.cwd(),
    objects: OBJECTS.map(([name, object]) => ({ name, object, own: descriptors(object) })),
    listeners: new Map(process.eventNames().map((event) => [event, process.rawListeners(event)])),
    otel: { ...globalThis[OTEL] },
    servers: openServers(),
  };
}

/** Name each difference to `before`, and put the old state back so that the next file has it. */
export function restoreLeaks(before) {
  return [
    ...restoreEnvironment(before.env),
    ...restoreDirectory(before.cwd),
    ...before.objects.flatMap(restoreObject),
    ...restoreListeners(before.listeners),
    ...restoreTelemetry(before.otel),
    ...(openServers() > before.servers ? ["an open server"] : []),
  ];
}

function restoreEnvironment(env) {
  const names = new Set([...Object.keys(env), ...Object.keys(process.env)]);
  return [...names]
    .filter((name) => process.env[name] !== env[name])
    .map((name) => {
      if (env[name] === undefined) delete process.env[name];
      else process.env[name] = env[name];
      return `process.env.${name}`;
    });
}

function restoreDirectory(cwd) {
  if (process.cwd() === cwd) return [];
  process.chdir(cwd);
  return ["process.cwd()"];
}

function restoreObject({ name, object, own }) {
  const now = descriptors(object);
  const changed = [...new Set([...own.keys(), ...now.keys()])].filter(
    (key) => !sameDescriptor(own.get(key), now.get(key)) && !isSetOnLoad(object, key, own),
  );
  for (const key of changed) {
    const old = own.get(key);
    if (old === undefined) Reflect.deleteProperty(object, key);
    else Reflect.defineProperty(object, key, old);
  }
  return changed.map((key) => name + (typeof key === "symbol" ? `[${String(key)}]` : `.${key}`));
}

function isSetOnLoad(object, key, own) {
  if (object === process) return PROCESS_INTERNALS.has(key);
  return (
    object === globalThis && !own.has(key) && SET_ON_LOAD.some((known) => known.test(String(key)))
  );
}

function restoreTelemetry(before) {
  const now = globalThis[OTEL] ?? {};
  const names = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...names]
    .filter((name) => !OTEL_ON_LOAD.has(name) && now[name] !== before[name])
    .map((name) => {
      if (before[name] === undefined) delete now[name];
      else now[name] = before[name];
      return `OpenTelemetry ${name}`;
    });
}

// An "exit" listener runs when the process ends, so no later file can see it.
function restoreListeners(before) {
  const events = new Set([...before.keys(), ...process.eventNames()]);
  events.delete("exit");
  return [...events].flatMap((event) => {
    const old = before.get(event) ?? [];
    const now = process.rawListeners(event);
    if (old.length === now.length && old.every((listener, i) => listener === now[i])) return [];
    process.removeAllListeners(event);
    for (const listener of old) process.on(event, listener);
    return [`process listeners of ${String(event)}`];
  });
}

// `process.env` is compared by value above. The descriptor of a getter does not call the getter.
function descriptors(object) {
  return new Map(
    Reflect.ownKeys(object).map((key) => [key, Reflect.getOwnPropertyDescriptor(object, key)]),
  );
}

// No property and a property that is undefined are the same for a reader.
function sameDescriptor(a, b) {
  return Object.is(a?.value, b?.value) && a?.get === b?.get && a?.set === b?.set;
}

function openServers() {
  return process.getActiveResourcesInfo().filter((name) => /^(TCP|Pipe)ServerWrap$/.test(name))
    .length;
}
