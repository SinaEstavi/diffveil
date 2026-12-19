import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { evaluate } from "./check.js";
import { decode, loadConfig, maxBytes, readBeneath } from "./io.js";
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
function runner(cwd: string) {
  return (...args: string[]) => {
    let data: Buffer;
    try {
      data = execFileSync("git", [...globals, ...args], {
        cwd, shell: false, timeout: 15_000, maxBuffer: maxBytes, stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C", LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
      });
    } catch {
      if (args[0] === "--version") throw new DiffveilError(gitRequirement);
      throw new DiffveilError("Git " + args[0] + " failed. Check repository, refs, Git version and available history.");
    }
    return decode(data);
  };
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
interface Entry { mode: string; id: string }
function entries(git: Git, tree?: string) {
  const rows = tree ? git("ls-tree", "-rz", tree, "--") : git("ls-files", "--stage", "-z", "--");
  const map = new Map<string, Entry>();
  for (const row of nul(rows)) {
    const tab = row.indexOf("\t");
    const [mode, second, third] = row.slice(0, tab).split(" ");
    const name = row.slice(tab + 1);
    safePath(name);
    ensure(tab > 0 && mode && (tree || third === "0") && !map.has(name), "Unmerged or invalid Git entry");
    map.set(name, { mode, id: oid((tree ? third : second)!) });
  }
  return map;
}
function show(git: Git, tree: string | undefined, name: string, entry: Entry) {
  ensure(/^100(?:644|755)$/.test(entry.mode), "Unsupported Git file type: " + name);
  if (tree) return git("show", ...diffFlags, tree + ":" + name, "--");
  return git("cat-file", "blob", entry.id);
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
  // Use Git for tree/index comparisons only. Hash checked regular files in Node.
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
  const old = entries(git, ancestor), next = entries(git, tree);
  if (working) {
    for (const name of nul(git("ls-files", "--others", "--exclude-standard", "-z", "--"))) {
      safePath(name);
      next.set(name, { mode: "100644", id: "" });
    }
  }
  const files: FilePair[] = [];
  let budget = maxBytes;
  for (const name of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(name), b = next.get(name);
    let post: string | null = null;
    if (working && b) {
      const file = readBeneath(top, name);
      if (file) {
        const { bytes, mode } = file;
        ensure(/^100(?:644|755)$/.test(b.mode), "Unsupported Git file type");
        const hash = createHash(ancestor.length === 40 ? "sha1" : "sha256")
          .update("blob " + bytes.length + "\0").update(bytes).digest("hex");
        if (hash === a?.id && a.mode === mode) continue;
        post = decode(bytes);
      } else ensure(b.id !== "", "Untracked file disappeared");
    } else if (b) {
      if (a?.id === b.id && a.mode === b.mode) continue;
      post = show(git, tree, name, b);
    }
    if (!a && post === null) continue;
    const pre = a ? show(git, ancestor, name, a) : null;
    budget -= (pre?.length ?? 0) + (post?.length ?? 0);
    ensure(budget >= 0, "Changed text budget exceeded");
    files.push({ beforePath: a ? name : null, afterPath: post === null ? null : name, before: pre, after: post });
  }
  const pairs = pairMoves(files, moves, working);
  validateFiles(pairs);
  return evaluate(pairs, settings, "git");
}
