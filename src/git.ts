import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync, type BigIntStats } from "node:fs";
import { dirname, join } from "node:path";
import { evaluate } from "./check.js";
import { decode, loadConfig, maxBytes, readBeneath, statBeneath } from "./io.js";
import { DiffveilError, ensure, safePath, validateFiles, type FilePair, type RepoOptions, type Report } from "./types.js";

const gitRequirement = "Git >=2.44 with --no-lazy-fetch support required";
const globals = [
  "--no-pager", "--no-replace-objects", "--no-lazy-fetch", "--no-optional-locks", "--literal-pathspecs",
  "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
  "-c", "core.quotePath=false", "-c", "diff.external=", "-c", "color.ui=false",
  "-c", "core.untrackedCache=false", "-c", "submodule.recurse=false", "-c", "protocol.allow=never",
];
const diffFlags = ["--no-ext-diff", "--no-textconv", "--no-color", "-z"];
const oidPattern = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
function oid(text: string) {
  ensure(oidPattern.test(text), "Invalid Git object ID");
  return text;
}
function gitBytes(cwd: string, ...args: string[]) {
  try {
    return execFileSync("git", [...globals, ...args], {
      cwd, shell: false, timeout: 15_000, maxBuffer: maxBytes, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C", LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
    });
  } catch {
    if (args[0] === "--version") throw new DiffveilError(gitRequirement);
    throw new DiffveilError("Git " + args[0] + " failed. Check repository, refs, Git version and available history.");
  }
}
function runner(cwd: string) {
  return (...args: string[]) => decode(gitBytes(cwd, ...args));
}
type Git = ReturnType<typeof runner>;
function resolveRef(git: Git, ref: string) {
  ensure(typeof ref === "string" && ref && !ref.startsWith("-") && !/[\0\r\n]/.test(ref), "Invalid Git ref");
  return oid(git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim());
}
function defaultBase(git: Git) {
  for (const name of ["origin/HEAD", "main", "master"]) {
    try { return resolveRef(git, name); }
    catch (e) { if (!(e instanceof DiffveilError)) throw e; }
  }
  throw new DiffveilError("No default base. Specify --base REF.");
}
function verifiedRoot(cwd: string, git: Git) {
  const top = realpathSync(git("rev-parse", "--show-toplevel").replace(/\r?\n$/, ""));
  // A local core.worktree override must not redirect reads outside the
  // caller's checkout. Linked worktrees have a .git file instead of a directory.
  for (let dir = cwd; ; dir = dirname(dir)) {
    const marker = lstatSync(join(dir, ".git"), { throwIfNoEntry: false });
    if (marker) {
      ensure(dir === top && (marker.isDirectory() || marker.isFile()), "Unexpected Git worktree root");
      return dir;
    }
    ensure(dir !== dirname(dir), "Cannot verify Git worktree root");
  }
}
function nul(data: string) {
  if (!data) return [];
  ensure(data.endsWith("\0"), "Truncated Git output");
  return data.slice(0, -1).split("\0");
}
interface Entry { mode: string; id: string; stat?: string; bytes?: Buffer }
function entries(git: Git, tree?: string, working = false) {
  const rows = tree ? git("ls-tree", "-rz", tree, "--") :
    git("ls-files", "--stage", "-z", ...(working ? ["--debug"] : []), "--");
  // --debug appends the cached stat AFTER the NUL-terminated path. Never
  // split filenames on newlines or accept a partial record as a clean file.
  const metadata = /  ctime: (\d+:\d+)\n  mtime: (\d+:\d+)\n  dev: \d+\tino: (\d+)\n  uid: \d+\tgid: \d+\n  size: (\d+)\tflags: [\da-f]+\n/y;
  const map = new Map<string, Entry>();
  for (let offset = 0; offset < rows.length;) {
    const end = rows.indexOf("\0", offset);
    ensure(end >= 0, "Truncated Git output");
    const row = rows.slice(offset, end);
    offset = end + 1;
    const tab = row.indexOf("\t");
    const [mode, second, third] = row.slice(0, tab).split(" ");
    const name = row.slice(tab + 1);
    safePath(name);
    ensure(tab > 0 && mode && (tree || third === "0") && !map.has(name), "Unmerged or invalid Git entry");
    const entry: Entry = { mode, id: oid((tree ? third : second)!) };
    if (working) {
      metadata.lastIndex = offset;
      const match = metadata.exec(rows);
      ensure(match, "Invalid Git index metadata");
      entry.stat = match.slice(1).join(" ");
      offset = metadata.lastIndex;
    }
    map.set(name, entry);
  }
  return map;
}
function text(bytes: Buffer) {
  return bytes.includes(0) || !isUtf8(bytes) ? undefined : decode(bytes);
}
function show(root: string, tree: string | undefined, name: string, entry: Entry) {
  ensure(/^100(?:644|755)$/.test(entry.mode), "Unsupported Git file type: " + name);
  if (entry.bytes) return text(entry.bytes);
  if (tree) return text(gitBytes(root, "show", ...diffFlags, tree + ":" + name, "--"));
  return text(gitBytes(root, "cat-file", "blob", entry.id));
}
function statKey(stat: BigIntStats) {
  const stamp = (ns: bigint) => ns / 1000000000n + ":" + ns % 1000000000n;
  return [stamp(stat.ctimeNs), stamp(stat.mtimeNs), BigInt.asUintN(32, stat.ino), stat.size].join(" ");
}
function blobId(bytes: Buffer, id: string) {
  return createHash(id.length === 40 ? "sha1" : "sha256")
    .update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}
function workingEntry(root: string, git: Git, name: string, base: Entry | undefined, index: Entry, indexTime: bigint): Entry | undefined {
  const stat = statBeneath(root, name);
  if (!stat) {
    ensure(index.id !== "", "Untracked file disappeared");
    return;
  }
  const mode = stat.isSymbolicLink() ? "120000" : stat.mode & 0o100n ? "100755" : "100644";
  // Recheck racy timestamps. Compare actual bytes against the merge-base
  // on any mismatch, including staged changes reverted on disk.
  if ((stat.isFile() || stat.isSymbolicLink()) && base?.id === index.id && base.mode === mode &&
    index.mode === mode && stat.mtimeNs < indexTime && index.stat === statKey(stat)) return index;
  if (stat.isSymbolicLink()) {
    // readlink returns the link text itself, even for broken links.
    const id = base?.mode === "120000" ? blobId(readlinkSync(join(root, name), { encoding: "buffer" }), base.id) : "";
    return { mode: "120000", id };
  }
  if (index.mode === "160000") {
    // Restrict diff-files to a gitlink. Regular paths could invoke clean filters.
    if (base?.id === index.id && stat.isDirectory() &&
      !git("diff-files", ...diffFlags, "--name-only", "--ignore-submodules=dirty", "--", name)) return index;
    return { mode: index.mode, id: "" };
  }
  if (stat.isDirectory()) return; // replaced by a directory, children listed separately
  const file = readBeneath(root, name);
  ensure(file, "Working file disappeared");
  return { ...file, id: base ? blobId(file.bytes, base.id) : "" };
}

// Untracked destinations never participate in Git's index rename detection.
// Pair exact matches first, then bounded 50% line-byte overlap for moved edits.
function similarity(a: string, b: string) {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) * 2 < max) return 0;
  const counts = new Map<string, number>();
  for (const line of a.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  let same = 0;
  for (const line of b.split("\n")) {
    const count = counts.get(line) ?? 0;
    if (count) {
      counts.set(line, count - 1);
      same += line.length + 1;
    }
  }
  return same / (max + 1);
}
function pairMoves(files: FilePair[], moves: Map<string, string>, working: boolean) {
  const news = new Map(files.filter(f => !f.beforePath).map(f => [f.afterPath!, f]));
  const used = new Set<FilePair>();
  let budget = maxBytes, comparisons = 100000;
  for (const f of files) {
    if (f.afterPath || !news.size) continue;
    const target = moves.get(f.beforePath!);
    let best = target ? news.get(target) : undefined;
    let score = 0;
    if (working && !best) {
      for (const candidate of news.values()) {
        budget -= f.before!.length + candidate.after!.length;
        ensure(--comparisons >= 0 && budget >= 0, "Working rename comparison limit exceeded");
        const next = similarity(f.before!, candidate.after!);
        if (next >= 0.5 && score < next) { score = next; best = candidate; }
        if (next === 1) break;
      }
    }
    if (best) {
      f.afterPath = best.afterPath;
      f.after = best.after;
      news.delete(best.afterPath!);
      used.add(best);
    }
  }
  return files.filter(f => !used.has(f));
}

export function checkRepo(root: string, options: RepoOptions = {}): Report {
  const { base, head, staged = false, config, ...policy } = options;
  ensure(typeof staged === "boolean" && (head === undefined || (!staged && base !== undefined)), "Use --head with --base and without --staged");
  const cwd = realpathSync(root);
  const probe = runner(cwd);
  const v = /^git version (\d+)\.(\d+)/.exec(probe("--version"));
  ensure(v && (+v[1]! > 2 || (+v[1]! === 2 && +v[2]! >= 44)), gitRequirement);
  const top = verifiedRoot(cwd, probe);
  const git = runner(top);
  const settings = { ...loadConfig(top, config), ...policy };
  const baseId = base === undefined ? defaultBase(git) : resolveRef(git, base);
  const tip = resolveRef(git, head ?? "HEAD");
  const ancestor = oid(git("merge-base", baseId, tip).trim());
  const working = !staged && head === undefined;
  const tree = head === undefined ? undefined : tip;
  // Never let a repository-defined clean filter process working files.
  // Compare tree/index objects here. Verify working file candidates in Node.
  const changes = nul(git("diff", ...diffFlags, "--name-status", "-M50%", "--ignore-submodules=dirty",
    ...(tree ? [ancestor, tree] : ["--cached", ancestor]), "--"));
  const moves = new Map<string, string>();
  for (let i = 0; i < changes.length;) {
    const status = changes[i++]!, name = changes[i++]!;
    safePath(name);
    if (status.startsWith("R")) {
      const dest = changes[i++]!;
      safePath(dest);
      moves.set(name, dest);
    }
  }
  const old = entries(git, ancestor), next = entries(git, tree, working);
  const skipped = new Map<string, string>();
  let indexTime = 0n;
  if (working) {
    const indexPath = git("rev-parse", "--path-format=absolute", "--git-path", "index").replace(/\r?\n$/, "");
    indexTime = lstatSync(indexPath, { bigint: true, throwIfNoEntry: false })?.mtimeNs ?? 0n;
    for (const name of nul(git("ls-files", "--others", "--exclude-standard", "-z", "--"))) {
      if (name.endsWith("/")) {
        const dir = name.slice(0, -1);
        safePath(dir);
        skipped.set(dir, "nested-repo");
        continue;
      }
      safePath(name);
      next.set(name, { mode: "100644", id: "" });
    }
  }
  const files: FilePair[] = [];
  let budget = maxBytes;
  for (const name of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(name), entry = next.get(name);
    const b = working && entry ? workingEntry(top, git, name, a, entry, indexTime) : entry;
    if (a?.id === b?.id && a?.mode === b?.mode) continue;
    if (a?.mode === "120000" || b?.mode === "120000") {
      skipped.set(name, "symlink");
      continue;
    }
    if (a?.mode === "160000" || b?.mode === "160000") {
      skipped.set(name, "submodule");
      continue;
    }
    const post = b ? show(top, tree, name, b) : null;
    const pre = a ? show(top, ancestor, name, a) : null;
    if (pre === undefined || post === undefined) {
      skipped.set(name, "binary");
      continue;
    }
    budget -= (pre?.length ?? 0) + (post?.length ?? 0);
    ensure(budget >= 0, "Changed text budget exceeded");
    files.push({ beforePath: a ? name : null, afterPath: post === null ? null : name, before: pre, after: post });
  }
  const pairs = pairMoves(files, moves, working);
  validateFiles(pairs);
  return evaluate(pairs, settings, "git", skipped);
}
