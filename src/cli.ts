#!/usr/bin/env node
import { parseArgs } from "node:util";
import { checkPatch, checkSnapshots } from "./check.js";
import { VERSION, ensure, rank, record, validateFiles, type RepoOptions, type Report, type Severity } from "./types.js";
import { formatSarif, formatText, printable } from "./format.js";

const usage = [
  "diffveil check [--base REF] [--head REF | --staged] [--diff-file F|- | --snapshots F]",
  "  [--allow GLOB]... [--deny GLOB]... [--allow-sensitive] [--config PATH]",
  "  [--max-delete-ratio 0..1] [--min-lines N] [--fail-on error|warn|info]",
  "  [--format text|json|sarif] [--json] [--require-full] [--no-snippets]",
  "diffveil hook claude-stop [Git and policy options]",
  "diffveil demo [--format text|json|sarif]",
  "diffveil --mcp | --help [--json] | --version",
  "check exits 0 below threshold, 1 on findings, 2 on missing evidence or errors.",
].join("\n");
const bool = { type: "boolean" } as const, str = { type: "string" } as const;
const args = process.argv.slice(2);
const hook = args[0] === "hook" && args[1] === "claude-stop";
const write = (s: string) => process.stdout.write(s + "\n");
const warn = (s: string) => process.stderr.write("diffveil: " + s + "\n");
let json = args.includes("--json") || args.includes("--format=json") || args[args.indexOf("--format") + 1] === "json";

function demo(noSnippets = false) {
  return checkSnapshots([
    { beforePath: "src/cart.ts", afterPath: "src/cart.ts", before: "export function total() { return 42 }", after: "" },
    { beforePath: null, afterPath: "tests/cart.test.ts", before: null, after: "test.skip('checkout', runCheckout)" },
    { beforePath: "theme.css", afterPath: "theme.css", before: ":root { --accent: blue; }", after: ":root {}" },
  ], { noSnippets });
}
async function main(): Promise<number> {
  if (args[0] === "--mcp") {
    ensure(args.length === 1, "Unexpected MCP argument");
    await (await import("./mcp.js")).serve();
    return 0;
  }
  const { values: v, positionals: commands, tokens } = parseArgs({
    args, strict: true, allowPositionals: true, tokens: true, options: {
      base: str, head: str, staged: bool, "diff-file": str, snapshots: str,
      allow: { ...str, multiple: true }, deny: { ...str, multiple: true },
      "allow-sensitive": bool, "max-delete-ratio": str, "min-lines": str,
      "fail-on": str, format: str, "require-full": bool, "no-snippets": bool,
      config: str, json: bool, help: bool, version: bool,
    },
  });
  const used = new Set<string>();
  for (const t of tokens) {
    if (t.kind !== "option") continue;
    ensure(t.value !== "" && (!used.has(t.name) || ["allow", "deny"].includes(t.name)), "Empty or repeated option");
    used.add(t.name);
  }
  if (v.version || v.help) {
    ensure(!commands.length && used.size === (v.help && v.json ? 2 : 1), usage);
    write(v.version ? VERSION : v.json ? JSON.stringify({ schemaVersion: 1, tool: "diffveil", version: VERSION, usage }) : usage);
    return 0;
  }
  const format = v.format ?? (v.json ? "json" : "text");
  ensure(["text", "json", "sarif"].includes(format) && (!v.json || format === "json"), "Invalid format");
  json = format === "json";
  let report: Report;
  const sample = commands.length === 1 && commands[0] === "demo";
  if (sample) {
    ensure([...used].every(k => ["json", "format", "no-snippets"].includes(k)), usage);
    report = demo(v["no-snippets"]);
  } else {
    ensure(hook ? commands.length === 2 && !v.json && !v.format :
      commands.length === 1 && commands[0] === "check", usage);
    const input = v["diff-file"] ?? v.snapshots;
    ensure(!input || (!hook && !(v["diff-file"] && v.snapshots) && !v.base && !v.head && !v.staged), usage);
    const policy: RepoOptions = {};
    if (v.allow) policy.allow = v.allow;
    if (v.deny) policy.deny = v.deny;
    if (v["allow-sensitive"]) policy.allowSensitive = true;
    if (v["require-full"]) policy.requireFull = true;
    if (v["no-snippets"]) policy.noSnippets = true;
    if (v["fail-on"]) policy.failOn = v["fail-on"] as Severity;
    if (v["min-lines"]) {
      ensure(/^\d+$/.test(v["min-lines"]), "Invalid min-lines");
      policy.minLines = Number(v["min-lines"]);
    }
    if (v["max-delete-ratio"]) {
      ensure(/^(?:\d+\.?\d*|\.\d+)$/.test(v["max-delete-ratio"]), "Invalid max-delete-ratio");
      policy.maxDeleteRatio = Number(v["max-delete-ratio"]);
    }
    const { readFileSync, realpathSync } = await import("node:fs");
    const { decode, loadConfig } = await import("./io.js");
    const { parseJson } = await import("./json.js");
    if (input) {
      const options = { ...loadConfig(realpathSync("."), v.config), ...policy };
      const data = decode(readFileSync(input === "-" ? 0 : input));
      if (v.snapshots) {
        let files: unknown;
        try { files = parseJson(data); }
        catch { throw new Error("Invalid snapshot JSON"); }
        validateFiles(files);
        report = checkSnapshots(files, options);
      } else report = checkPatch(data, options);
    } else {
      if (v.base) policy.base = v.base;
      if (v.head) policy.head = v.head;
      if (v.staged) policy.staged = true;
      if (v.config) policy.config = v.config;
      let cwd = process.cwd(), active = false;
      if (hook) {
        let payload: unknown;
        try { payload = parseJson(decode(readFileSync(0))); }
        catch { throw new Error("Invalid Stop event JSON"); }
        ensure(record(payload) && (!("cwd" in payload) || typeof payload.cwd === "string") &&
          (!("stop_hook_active" in payload) || typeof payload.stop_hook_active === "boolean"), "Invalid Stop event");
        if (typeof payload.cwd === "string") cwd = payload.cwd;
        active = payload.stop_hook_active === true;
        policy.noSnippets = true;
      }
      report = (await import("./git.js")).checkRepo(cwd, policy);
      if (hook) {
        const block = !active && report.status === "fail";
        if (report.findings.length) {
          const ordered = [...report.findings].sort((a,b) => rank[b.severity] - rank[a.severity]);
          const summary = ordered.slice(0, 5).map(f => printable(f.rule + " " + f.path + ":" + f.line + " " + f.message).slice(0, 240)).join("\n");
          warn((block ? "Fix or explicitly accept these findings before stopping" : "warning, allowing Stop") + "\n" + summary);
        } else if (active) warn("warning, Stop loop guard active. No findings, allowing Stop.");
        return block ? 2 : 0;
      }
    }
  }
  write(json ? JSON.stringify(report) : format === "sarif" ? JSON.stringify(formatSarif(report)) : formatText(report));
  return sample || report.status === "pass" ? 0 : 1;
}

try { process.exitCode = await main(); }
catch (e) {
  warn((hook ? "warning, allowing Stop. " : "") + printable(e instanceof Error ? e.message : "Check failed"));
  if (json && !hook && args[0] !== "--mcp") {
    const mode = args.some(a => a.startsWith("--diff-file")) ? "patch" : args.some(a => a.startsWith("--snapshots")) ? "snapshot" : "git";
    write(JSON.stringify({ schemaVersion: 1, tool: "diffveil", version: VERSION, status: "error",
      coverage: { mode, checked: [], unavailable: ["verification"] }, summary: { files: 0, total: 0, error: 0, warn: 0, info: 0 }, findings: [] }));
  }
  process.exitCode = hook ? 0 : 2;
}
