import { ensure, rank, RULES, VERSION, validateFiles, type FilePair, type Finding, type Options,
  type Mode, type Report, type Rule, type Severity } from "./types.js";
import { parseUnifiedDiff, type Change } from "./patch.js";
import { validateOptions, denied } from "./options.js";
import { linesOf, deletedLines } from "./ratio.js";
import { fileRoute, generated, lockfile, signals, testFile, type Signal } from "./signals.js";
import { jsonKind, parseJson, reductions } from "./json.js";
import { tomlSubset, yamlLite } from "./lint.js";

const checks = ["symbols", "routes", "styles", "config-keys", "suppressions", "debug",
  "scope", "whole-file-delete-ratio", "file-deletion", "whole-file-syntax", "tests"];
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const conflictEdge = /^(?:<{7}|>{7})(?: |$)/;

export function evaluate(files: Change[], options: Options, mode: Mode, skipped: ReadonlyMap<string, string> = new Map()): Report {
  validateOptions(options);
  const outside = denied(options);
  const findings: Finding[] = [];
  const unavailable = new Set(skipped.values());
  const removed: (Signal & { path: string })[] = [];
  const added = new Set<string>();
  let netFaces = 0;
  let lostFace: (Signal & {path: string}) | undefined;
  const threshold = options.failOn ?? "error";
  let netTests = 0, lostTest: { path: string; line: number } | undefined;
  let size = 0;
  function emit(rule: Rule, severity: Severity, path: string, line = 1, symbol?: string, text?: string, detail?: string) {
    if (options.accept?.some(a => a.rule === rule && a.path === path &&
      (a.symbol === undefined || a.symbol === symbol))) return;
    const message = detail ?? (RULES[rule] + (symbol ? " — " + symbol : ""));
    size += path.length + message.length + (symbol?.length ?? 0) + 320;
    ensure(size <= 16_000_000 && findings.length < 20000, "Finding budget exceeded");
    const f: Finding = { rule, severity, path, line, message };
    if (symbol !== undefined) f.symbol = symbol;
    if (!options.noSnippets && text) f.snippet = text.slice(0, 160);
    findings.push(f);
  }
  if (mode === "patch") unavailable.add("whole-file-delete-ratio");
  // Scope is knowable even when there is no text to inspect.
  for (const path of skipped.keys()) if (outside(path)) emit("DV007", "error", path);
  for (const file of files) {
    const { beforePath: from, afterPath: to, before, after, hunks } = file;
    const path = (to ?? from)!;
    const isLockfile = lockfile.test(path);
    const rename = !!(from && to && from !== to);
    const partial = !!(hunks && from && to);
    const old = hunks ? hunks.flatMap(h => h.before) : linesOf(before);
    const next = hunks ? hunks.flatMap(h => h.after) : linesOf(after);
    const oldNums = hunks?.flatMap(h => h.before.map((_, i) => h.oldStart + i));
    const nextNums = hunks?.flatMap(h => h.after.map((_, i) => h.newStart + i));
    for (const p of new Set([from, to])) if (p && outside(p)) emit("DV007", "error", p);
    if (partial) {
      unavailable.add("whole-file-syntax");
      if (!isLockfile && (jsonKind(path) || path.endsWith(".toml"))) unavailable.add("config-keys");
    }
    const a = signals(from ?? path, old, oldNums), b = signals(path, next, nextNums);
    // Multiple @font-face blocks can coexist without a distinct symbol name.
    netFaces += b.faces - a.faces;
    if (a.faces > b.faces && !lostFace) lostFace = { ...a.structural.get("DV003:@font-face")!, path: from! };
    for (const [key, s] of a.structural) if (!b.structural.has(key)) removed.push({ ...s, path: from! });
    for (const key of b.structural.keys()) if (!a.structural.has(key)) added.add(key);
    const oldRoute = from && fileRoute(from), nextRoute = to && fileRoute(to);
    if (oldRoute && oldRoute !== nextRoute) removed.push({
      rule: "DV002", severity: "error", path: from!, line: 1, name: oldRoute, text: "",
    });
    if (nextRoute && oldRoute !== nextRoute) added.add("DV002:" + nextRoute);
    for (const [key, { sample, count }] of b.counts) {
      if (count > (a.counts.get(key)?.count ?? 0)) {
        emit(sample.rule, sample.severity, path, sample.line, sample.name, sample.text);
      }
    }
    if (from && !hunks && !rename) {
      const nonblank = old.filter(s => s.trim());
      if (nonblank.length >= (options.minLines ?? 40)) {
        const deleted = deletedLines(nonblank, next.filter(s => s.trim()));
        if (deleted / nonblank.length > (options.maxDeleteRatio ?? 0.35)) {
          emit("DV008", "error", path, 1, deleted + "/" + nonblank.length);
        }
      }
    }
    if (!to) {
      emit("DV009", old.length >= 200 ? "error" : "warn", path);
      if (testFile.test(path)) emit("DV011", "error", path, 1, "test file deleted");
    }
    netTests += b.tests - a.tests;
    if (a.tests > b.tests && to && !lostTest) lostTest = { path, line: a.testLine };
    if (next.some(line => conflictEdge.test(line))) for (const [i, line] of next.entries()) {
      if (conflictEdge.test(line) || /^={7}(?: |$)/.test(line)) {
        emit("DV010", "error", path, nextNums?.[i] ?? i + 1, "conflict marker", line);
      }
    }
    if (partial) continue;
    const kind = jsonKind(path);
    if (kind) {
      let parsed: unknown, previous: unknown;
      try {
        if (to) parsed = parseJson(after!, kind === "jsonc");
      } catch (e) {
        if (!isLockfile && from && jsonKind(from)) unavailable.add("config-keys");
        emit("DV010", "error", path, 1, e instanceof SyntaxError ? "Invalid " + kind.toUpperCase() : (e as Error).message);
        continue;
      }
      if (!isLockfile && from && jsonKind(from)) {
        try { previous = parseJson(before!, jsonKind(from) === "jsonc"); }
        catch { unavailable.add("config-keys"); continue; }
        reductions(previous, parsed, (key, array) =>
          emit("DV004", array ? "warn" : "error", path, 1, key));
      }
    } else if (/\.toml$/i.test(path)) {
      const keys = tomlSubset(next, (n, msg, unsupported) => {
        if (unsupported) unavailable.add("toml-subset");
        emit("DV010", unsupported ? "info" : "warn", path, n, msg, next[n - 1]);
      });
      if (from?.endsWith(".toml")) {
        if (!keys) { unavailable.add("config-keys"); continue; }
        const previous = tomlSubset(old, () => {});
        if (!previous) unavailable.add("config-keys");
        else for (const key of previous) if (!keys.has(key)) emit("DV004", "warn", path, 1, key);
      }
    } else if (!isLockfile && !generated.test(path) && /\.ya?ml$/i.test(path)) {
      yamlLite(next, (n, msg) => emit("DV010", "warn", path, n, msg, next[n - 1]));
    }
  }
  for (const s of removed) {
    if (s.rule === "DV003" && s.name === "@font-face") continue;
    if (!added.has(s.rule + ":" + s.name)) emit(s.rule, s.severity, s.path, s.line, s.name, s.text);
  }
  if (netFaces < 0 && lostFace) emit("DV003", "warn", lostFace.path, lostFace.line, lostFace.name, lostFace.text);
  if (netTests < 0 && lostTest) emit("DV011", "error", lostTest.path, lostTest.line, "net test cases " + netTests);
  ensure(!options.requireFull || !unavailable.size, "Incomplete coverage: " + [...unavailable].join(", "));
  findings.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.rule, b.rule) || compare(a.message, b.message));
  const summary = { files: files.length, total: findings.length, error: 0, warn: 0, info: 0 };
  for (const finding of findings) summary[finding.severity]++;
  return {
    schemaVersion: 1, tool: "diffveil", version: VERSION,
    status: findings.some(f => rank[f.severity] >= rank[threshold]) ? "fail" : "pass",
    coverage: { mode, checked: checks.filter(c => !unavailable.has(c)), unavailable: [...unavailable].sort() },
    summary, findings,
  };
}

export function checkSnapshots(files: FilePair[], options: Options = {}): Report {
  validateFiles(files);
  return evaluate(files, options, "snapshot");
}
export function checkPatch(patch: string, options: Options = {}): Report {
  return evaluate(parseUnifiedDiff(patch), options, "patch");
}
