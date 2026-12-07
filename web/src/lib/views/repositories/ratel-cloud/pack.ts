import { promisify } from "node:util";
import { gunzip, gunzipSync, gzip } from "node:zlib";
import type { SandboxBuildAgent } from "@/lib/contracts/sandbox-builder";
import {
  basename,
  holdsSecret,
  isInside,
  isSecretPath,
  MANIFESTS,
} from "../code-agents/domain/paths";

/**
 * The repository as it goes to Ratel Cloud for a build (ADR-0015, "What leaves a self-hosted
 * install"): the gzip tar of GitHub, with no file that can hold a secret by the rules of the
 * detection (`code-agents/domain/paths.ts`: its name, or a private key in its text). When the
 * result is larger than the upload cap, only the folder of the agent, its entry point and the
 * manifests at the root go. An agent at the root has no folder that is smaller than the
 * repository: then nothing goes, and `tooLarge` says why. Each such choice is a line of `notes`,
 * for the build log.
 */
export type PackedRepository = {
  tarball: Uint8Array;
  notes: string[];
  /** Set when the repository cannot go to Ratel Cloud: why, for a person. */
  tooLarge?: string;
};

/** One file of a tar, with the path that its headers give. */
export type TarFile = { path: string; type: string; body: Buffer };

const BLOCK = 512;
/** The most paths of secret files that a note names. */
const NAMED_SECRETS = 10;

/** One entry of a tar: its raw blocks (its pax or GNU headers first), its header and body. */
type Entry = TarFile & { raw: Buffer; header: Buffer };

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

export async function packRepository(
  tarball: Uint8Array,
  agent: Pick<SandboxBuildAgent, "folder" | "entryPoint">,
  maxBytes: number,
): Promise<PackedRepository> {
  const entries = readEntries(await gunzipTar(tarball));
  const secrets = entries.filter(isSecretEntry);
  const safe = entries.filter((entry) => !secrets.includes(entry));
  const notes: string[] = [];
  if (secrets.length > 0) {
    const named = secrets.slice(0, NAMED_SECRETS).map((entry) => repositoryPath(entry.path));
    const more =
      secrets.length > NAMED_SECRETS ? `, and ${secrets.length - NAMED_SECRETS} more` : "";
    notes.push(
      `${secrets.length} files that can hold a secret were not sent to Ratel Cloud: ${named.join(", ")}${more}.`,
    );
  }
  const whole = await writeTar(safe);
  if (whole.byteLength <= maxBytes) return { tarball: whole, notes };
  if (agent.folder === "") {
    const tooLarge = `The agent is at the root of the repository, and the repository is larger than the upload limit of ${mib(maxBytes)}: Ratel Cloud cannot build the agent from a part of it, so nothing was sent to Ratel Cloud. Move the agent into a folder, or use Your image.`;
    notes.push(tooLarge);
    return { tarball: new Uint8Array(), notes, tooLarge };
  }
  const used = safe.filter((entry) => usedByDetection(repositoryPath(entry.path), agent));
  notes.push(
    `The repository is larger than the upload limit of ${mib(maxBytes)}: only the folder of the agent (${agent.folder}), its entry point and the manifests at the root were sent to Ratel Cloud.`,
  );
  return { tarball: await writeTar(used), notes };
}

/** The files of a gzip tar, in order, with the paths of their pax or GNU headers. */
export function tarFiles(tarball: Uint8Array): TarFile[] {
  return readEntries(gunzipSync(tarball)).map(({ path, type, body }) => ({ path, type, body }));
}

async function gunzipTar(tarball: Uint8Array): Promise<Buffer> {
  try {
    return await gunzipAsync(tarball);
  } catch {
    throw new Error("The repository is not a gzip tar.");
  }
}

/**
 * The entries of a tar. A pax header (`x`) or a GNU long name (`L`) belongs to the entry after
 * it and stays in its raw blocks; a global pax header (`g`) is an entry of its own.
 */
function readEntries(tar: Buffer): Entry[] {
  const entries: Entry[] = [];
  let offset = 0;
  let pending = null as { start: number; path: string | null } | null;
  let ended = false;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) {
      ended = true;
      break;
    }
    if (!checksumValid(header)) throw new Error("The repository is not a valid tar.");
    const type = String.fromCharCode(header[156] || 48);
    const size = sizeOf(header);
    const bodyStart = offset + BLOCK;
    const next = bodyStart + Math.ceil(size / BLOCK) * BLOCK;
    if (next > tar.length) throw new Error("The repository tar ends early.");
    const body = tar.subarray(bodyStart, bodyStart + size);
    if (type === "x" || type === "L") {
      const path = type === "x" ? paxPath(body) : body.toString("utf8").replace(/\0+$/, "");
      pending = { start: pending?.start ?? offset, path: path ?? pending?.path ?? null };
      offset = next;
      continue;
    }
    entries.push({
      path: pending?.path ?? headerPath(header),
      type,
      body,
      header,
      raw: tar.subarray(pending?.start ?? offset, next),
    });
    pending = null;
    offset = next;
  }
  if (!ended) throw new Error("The repository is not a valid tar: it has no end.");
  return entries;
}

async function writeTar(entries: readonly Entry[]): Promise<Uint8Array> {
  return gzipAsync(Buffer.concat([...entries.map((entry) => entry.raw), Buffer.alloc(BLOCK * 2)]));
}

/** A file whose name or text can hold a secret; a link to such a file too. */
function isSecretEntry(entry: Entry): boolean {
  const path = repositoryPath(entry.path);
  if (path && isSecretPath(path)) return true;
  if (entry.type === "1" || entry.type === "2") {
    return isSecretPath(cString(entry.header.subarray(157, 257)));
  }
  return isFile(entry) && holdsSecret(entry.body.toString("latin1"));
}

/** The folder of the agent, its entry point, and the manifests and folders at the root. */
function usedByDetection(path: string, agent: Pick<SandboxBuildAgent, "folder" | "entryPoint">) {
  if (path === "" || path === agent.entryPoint) return true;
  if (isInside(path, agent.folder)) return true;
  return !path.includes("/") && basename(path) in MANIFESTS;
}

/** The path in the repository: GitHub's tarball has one leading folder. */
function repositoryPath(path: string): string {
  const slash = path.indexOf("/");
  return (slash < 0 ? "" : path.slice(slash + 1)).replace(/\/$/, "");
}

function isFile(entry: Entry): boolean {
  return entry.type === "0" || entry.type === "7";
}

function headerPath(header: Buffer): string {
  const name = cString(header.subarray(0, 100));
  const prefix = cString(header.subarray(345, 500));
  return prefix ? `${prefix}/${name}` : name;
}

/** The `path` of pax records (`<length> <key>=<value>\n`), or null when they name none. */
function paxPath(body: Buffer): string | null {
  let path: string | null = null;
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(body.subarray(at, space).toString("ascii"));
    if (!Number.isSafeInteger(length) || length <= 0) break;
    const record = body.subarray(space + 1, at + length - 1).toString("utf8");
    if (record.startsWith("path=")) path = record.slice("path=".length);
    at += length;
  }
  return path;
}

function sizeOf(header: Buffer): number {
  const field = header.subarray(124, 136);
  // A size over 8 GiB is base-256, with the high bit of the first byte set.
  if ((field[0] ?? 0) & 0x80) {
    let size = 0;
    for (const byte of field.subarray(1)) size = size * 256 + byte;
    return size;
  }
  return Number.parseInt(cString(field).trim() || "0", 8);
}

function checksumValid(header: Buffer): boolean {
  const stored = Number.parseInt(cString(header.subarray(148, 156)).trim(), 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : (header[i] ?? 0);
  return stored === sum;
}

function cString(bytes: Buffer): string {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end < 0 ? bytes.length : end).toString("utf8");
}

function mib(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}
