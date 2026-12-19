export const VERSION = "0.1.0";
export const RULES = {
  DV001: "Export removed",
  DV002: "HTTP route removed",
  DV003: "Style declaration removed",
  DV004: "Configuration reduced",
  DV005: "New test modifier or suppression",
  DV006: "New debug code or task marker",
  DV007: "Path outside scope",
  DV008: "Deletion ratio exceeded",
  DV009: "File deleted",
  DV010: "Syntax or conflict check",
  DV011: "Test coverage reduced",
} as const;
export type Rule = keyof typeof RULES;
export type Severity = "info" | "warn" | "error";
export type Mode = "snapshot" | "git" | "patch";
export interface FilePair {
  beforePath: string | null;
  afterPath: string | null;
  before: string | null;
  after: string | null;
}
export interface Acceptance {
  rule: Rule;
  path: string;
  symbol?: string;
  reason: string;
}
export interface Config {
  allow?: string[];
  deny?: string[];
  maxDeleteRatio?: number;
  minLines?: number;
  failOn?: Severity;
  accept?: Acceptance[];
}
export interface Options extends Config {
  noSnippets?: boolean;
  allowSensitive?: boolean;
  requireFull?: boolean;
}
export interface RepoOptions extends Options {
  base?: string;
  head?: string;
  staged?: boolean;
  config?: string;
}
export interface Finding {
  rule: Rule;
  severity: Severity;
  path: string;
  line: number;
  message: string;
  symbol?: string;
  snippet?: string;
}
export interface Coverage {
  mode: Mode;
  checked: string[];
  unavailable: string[];
}
export interface Report {
  schemaVersion: 1;
  tool: "diffveil";
  version: typeof VERSION;
  status: "pass" | "fail";
  coverage: Coverage;
  summary: Record<Severity, number> & { files: number; total: number };
  findings: Finding[];
}
export class DiffveilError extends Error {
  override name = "DiffveilError";
}
export function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new DiffveilError(message);
}
export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  ensure(record(value) && Object.keys(value).every(k => allowed.includes(k)), "Unexpected fields or invalid object");
}
export function safePath(value: unknown): asserts value is string {
  ensure(typeof value === "string" && value.length <= 4096 && value.isWellFormed() &&
    !/[\0\\]|^[a-z]:/i.test(value) && value.split("/").every(s => s && s !== "." && s !== ".."),
    "Expected a relative file path without traversal");
}
export function validateFiles(value: unknown): asserts value is FilePair[] {
  ensure(Array.isArray(value) && value.length <= 20000, "Expected a snapshot array (max 20000)");
  const old = new Set<string>(), next = new Set<string>();
  for (const f of value) {
    fields(f, ["before", "after", "beforePath", "afterPath"]);
    ensure(f.beforePath !== null || f.afterPath !== null, "Missing both paths");
    for (const [path, content, seen] of [[f.beforePath, f.before, old], [f.afterPath, f.after, next]] as const) {
      if (path === null) ensure(content === null || content === "", "Unexpected content on absent side");
      else {
        safePath(path);
        ensure(!seen.has(path), "Duplicate file path");
        seen.add(path);
        ensure(typeof content === "string" && !content.includes("\0"), "Expected text file content");
      }
    }
  }
}
export const rank = { info: 0, warn: 1, error: 2 };
