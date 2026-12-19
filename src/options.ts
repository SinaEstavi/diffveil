import { matcher } from "./glob.js";
import { ensure, fields, rank, RULES, safePath, type Config, type Options } from "./types.js";

const configKeys = ["allow", "deny", "minLines", "maxDeleteRatio", "failOn", "accept"];
const bools = ["noSnippets", "allowSensitive", "requireFull"];
export function validateOptions(value: unknown, configOnly = false): asserts value is Options {
  fields(value, configOnly ? configKeys : [...configKeys, ...bools]);
  for (const key of bools) if (key in value) ensure(typeof value[key] === "boolean", "Expected boolean");
  const { allow, deny, failOn, minLines, maxDeleteRatio, accept } = value as Config;
  if ("allow" in value) matcher(allow!);
  if ("deny" in value) matcher(deny!);
  if ("failOn" in value) ensure(typeof failOn === "string" && Object.hasOwn(rank, failOn), "Invalid failOn");
  if ("minLines" in value) ensure(Number.isSafeInteger(minLines) && minLines! >= 1, "minLines must be a positive integer");
  if ("maxDeleteRatio" in value) ensure(Number.isFinite(maxDeleteRatio) && maxDeleteRatio! >= 0 &&
    maxDeleteRatio! <= 1, "maxDeleteRatio must be in [0, 1]");
  if ("accept" in value) {
    ensure(Array.isArray(accept) && accept.length <= 1000, "Expected accept array (max 1000)");
    for (const a of accept) {
      fields(a, ["rule", "path", "symbol", "reason"]);
      safePath(a.path);
      ensure(typeof a.rule === "string" && Object.hasOwn(RULES, a.rule) &&
        (!("symbol" in a) || (typeof a.symbol === "string" && a.symbol.length > 0)), "Invalid acceptance");
      ensure(typeof a.reason === "string" && a.reason.trim(), "accept.reason must be non-empty");
    }
  }
}
export function denied(options: Options) {
  const allow = options.allow && matcher(options.allow);
  const deny = matcher(options.deny ?? []);
  const sensitive = allow && !options.allowSensitive && matcher(["**/.github/workflows/**", "**/.claude/**",
    "**/.codex/**", "**/.gemini/**", "**/.mcp.json", "**/.env*"]);
  return (path: string) => deny(path) || (allow && !allow(path)) || (sensitive && sensitive(path));
}
