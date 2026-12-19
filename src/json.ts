import { ensure, record } from "./types.js";

function cleanJsonc(source: string): string {
  // Keep whitespace between tokens. Removing comments must never join two values.
  const stripped = source.replace(/"(?:[^"\\\r\n]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|["]|\/\*/g, token => {
    ensure(token !== '"' && token !== "/*", "Unterminated JSONC token");
    return token.startsWith("/") ? " " : token;
  });
  let previous = "";
  return stripped.replace(/"(?:[^"\\]|\\.)*"|[^\s]/g, (token, at: number) => {
    if (token === "," && !["[", "{", ","].includes(previous) && /^\s*[\]}]/.test(stripped.slice(at + 1))) return "";
    previous = token;
    return token;
  });
}

// JSON.parse is the syntax authority. Scan only already-parsed documents,
// decoding keys with the same built-in parser to compare escaped spellings.
export function parseJson(input: string, comments = false): unknown {
  const source = comments ? cleanJsonc(input) : input;
  const value: unknown = JSON.parse(source);
  const scopes: Set<string>[] = [];
  for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (token[0] === "{") scopes.push(new Set());
    else if (token[0] === "}") scopes.pop();
    else if (/^\s*:/.test(source.slice(token.index + token[0].length))) {
      const key = JSON.parse(token[0]) as string;
      const keys = scopes.at(-1)!;
      ensure(!keys.has(key), "Duplicate JSON key");
      keys.add(key);
    }
    ensure(scopes.length <= 512, "JSON object depth limit exceeded");
  }
  return value;
}

export function jsonKind(path: string) {
  if (/(?:^|\/)(?:tsconfig[^/]*\.json|\.vscode\/[^/]+\.json|\.claude\/settings[^/]*\.json)$|\.jsonc$/i.test(path)) return "jsonc";
  return /\.json$/i.test(path) ? "json" : null;
}

type Reduction = (key: string, array: boolean) => void;
export function reductions(before: unknown, after: unknown, emit: Reduction, path = "", depth = 0) {
  ensure(depth < 512 && path.length <= 8192, "JSON comparison depth or path limit exceeded");
  if (Array.isArray(before)) {
    const next = Array.isArray(after) ? after : [];
    if (next.length < before.length) emit(path || "$", true);
    for (let i = 0; i < Math.min(before.length, next.length); i++) {
      reductions(before[i], next[i], emit, path + "[" + i + "]", depth + 1);
    }
  } else if (record(before)) {
    const next = record(after) ? after : {};
    for (const key of Object.keys(before)) {
      const name = path ? path + "." + key : key;
      if (!Object.hasOwn(next, key)) emit(name, false);
      else reductions(before[key], next[key], emit, name, depth + 1);
    }
  }
}
