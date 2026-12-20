import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensure, safePath, type Config } from "./types.js";
import { parseJson } from "./json.js";
import { validateOptions } from "./options.js";

export const maxBytes = 64 * 1024 * 1024;
export function decode(data: Buffer): string {
  ensure(data.length <= maxBytes, "File size limit exceeded");
  return new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(data);
}
export function statBeneath(root: string, name: string) {
  safePath(name);
  let path = root;
  const parts = name.split("/");
  const leaf = parts.pop()!;
  for (const part of parts) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    ensure(!stat.isSymbolicLink(), "Refusing symlink in " + name);
    ensure(stat.isDirectory(), "Invalid parent directory");
  }
  return lstatSync(join(path, leaf), { bigint: true, throwIfNoEntry: false });
}
export function readBeneath(root: string, name: string) {
  const leaf = statBeneath(root, name);
  if (!leaf) return;
  ensure(!leaf.isSymbolicLink(), "Refusing symlink in " + name);
  ensure(leaf.isFile() && leaf.size <= maxBytes, "Expected regular file: " + name);
  const path = join(root, name);
  ensure(realpathSync(path) === path, "Path leaves verified tree");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    ensure(stat.isFile() && stat.size <= maxBytes && realpathSync(path) === path, "Unsafe working file");
    const current = lstatSync(path);
    ensure(stat.dev === current.dev && stat.ino === current.ino, "Working file changed");
    const bytes = readFileSync(fd);
    ensure(bytes.length === stat.size, "File changed during read");
    return { bytes, mode: stat.mode & 0o100 ? "100755" : "100644" };
  } finally { closeSync(fd); }
}
export function loadConfig(root: string, explicit?: string): Config {
  const file = explicit === undefined ? readBeneath(root, ".diffveil.json")?.bytes : readFileSync(resolve(explicit));
  if (!file) return {};
  let config: unknown;
  try { config = parseJson(decode(file)); }
  catch { throw new Error("Invalid diffveil configuration JSON"); }
  validateOptions(config, true);
  return config;
}
