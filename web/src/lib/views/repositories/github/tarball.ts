import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

/**
 * Reads text files out of a repository's gzipped tarball, as GitHub's archive gives it: the files
 * under one top folder (`<owner>-<repo>-<sha>/`), long paths in pax or GNU headers. The archive
 * itself is in memory (the GitHub client gives it whole; the caller caps its size), but it is
 * unpacked as a stream and only the files that `keep` names and `accept` takes are kept, at most
 * `maxFileBytes` each: the unpacked repository is never in memory.
 */

export type TarballRead = {
  /** Whether to keep the file at this repository path (the top folder taken off). */
  keep(path: string): boolean;
  maxFileBytes: number;
  /** Whether to keep a file by its text (and its repository path), once read; all by default. */
  accept?(text: string, path: string): boolean;
};

const BLOCK = 512;

/** The kept files, by repository path. */
export async function readTarballFiles(
  tarball: Uint8Array,
  options: TarballRead,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  let buffer = Buffer.alloc(0);
  let longPath: string | null = null;
  const gunzip = Readable.from([
    Buffer.from(tarball.buffer, tarball.byteOffset, tarball.byteLength),
  ]).pipe(createGunzip());
  // One entry at a time: a header, then its body rounded up to whole blocks.
  let pending: { path: string; type: string; size: number; skip: number } | null = null;
  for await (const chunk of gunzip) {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    for (;;) {
      if (!pending) {
        if (buffer.length < BLOCK) break;
        const header = buffer.subarray(0, BLOCK);
        buffer = buffer.subarray(BLOCK);
        if (header.every((byte) => byte === 0)) continue;
        const size = Number.parseInt(field(header, 124, 12) || "0", 8);
        pending = {
          path: headerPath(header),
          type: field(header, 156, 1) || "0",
          size,
          skip: Math.ceil(size / BLOCK) * BLOCK,
        };
      }
      const entry = pending;
      const wanted = wants(entry, longPath, options);
      if (wanted && buffer.length < entry.skip) break;
      if (wanted) {
        const body = buffer.subarray(0, entry.size);
        if (entry.type === "x") longPath = paxPath(body.toString("utf8")) ?? longPath;
        else if (entry.type === "L") longPath = body.toString("utf8").replace(/\0[\s\S]*$/, "");
        else {
          const text = body.toString("utf8");
          const path = repositoryPath(longPath ?? entry.path);
          if (options.accept?.(text, path) ?? true) files.set(path, text);
          longPath = null;
        }
        buffer = buffer.subarray(entry.skip);
        pending = null;
        continue;
      }
      // Not kept: drop its blocks as they come.
      const dropped = Math.min(entry.skip, buffer.length);
      buffer = buffer.subarray(dropped);
      entry.skip -= dropped;
      if (entry.skip > 0) break;
      if (entry.type !== "g" && entry.type !== "x" && entry.type !== "L") longPath = null;
      pending = null;
    }
  }
  return files;
}

/** Whether an entry's body is read: a long-path header, or a kept regular file. */
function wants(
  entry: { path: string; type: string; size: number },
  longPath: string | null,
  options: TarballRead,
): boolean {
  if (entry.type === "x" || entry.type === "L") return true;
  if (entry.type !== "0" && entry.type !== "\0") return false;
  if (entry.size > options.maxFileBytes) return false;
  return options.keep(repositoryPath(longPath ?? entry.path));
}

function headerPath(header: Buffer): string {
  const name = field(header, 0, 100);
  const prefix = field(header, 257, 6).startsWith("ustar") ? field(header, 345, 155) : "";
  return prefix ? `${prefix}/${name}` : name;
}

/** The `path` record of a pax header: `<length> path=<value>\n`. */
function paxPath(body: string): string | null {
  for (const record of body.split("\n")) {
    const match = /^\d+ path=([\s\S]*)$/.exec(record);
    if (match) return match[1];
  }
  return null;
}

/** The path without the archive's top folder. */
function repositoryPath(path: string): string {
  const slash = path.indexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

function field(header: Buffer, offset: number, length: number): string {
  const raw = header.subarray(offset, offset + length).toString("utf8");
  const end = raw.indexOf("\0");
  return (end < 0 ? raw : raw.slice(0, end)).trim();
}
