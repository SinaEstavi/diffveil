export type Issue = (line: number, message: string, unsupported?: boolean) => void;

// Line-oriented lint only. Skip block scalar payloads and distinguish list items.
export function yamlLite(lines: string[], issue: Issue) {
  const levels = new Map<number, Set<string>>();
  let previous = 0, step = 0, block = -1;
  for (const [index, line] of lines.entries()) {
    const indent = line.match(/^[ \t]*/)![0];
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    if (block >= 0 && indent.length > block) continue;
    block = -1;
    if (indent.includes("\t")) issue(index + 1, "Tab in YAML indentation");
    if (text === "---" || text === "...") {
      levels.clear();
      previous = step = 0;
      continue;
    }
    const list = /^-\s+/.exec(text);
    // Measure the step at the dash, then track the key column for nested fields.
    const column = indent.length;
    if (column > previous) {
      if (!step) step = column - previous;
      else if (column - previous !== step) issue(index + 1, "Inconsistent YAML indentation step");
    } else if (column && step && column % step) issue(index + 1, "Inconsistent YAML indentation");
    const depth = column + (list?.[0].length ?? 0);
    previous = depth;
    for (const level of levels.keys()) if (level > depth || (list && level >= depth)) levels.delete(level);
    if (!levels.has(depth)) levels.set(depth, new Set());
    const item = text.slice(list?.[0].length ?? 0);
    const key = /^(?:"([^"]+)"|'([^']+)'|([^:'"#[\]{}]+)):(?:\s+|$)/.exec(item);
    if (key) {
      const name = (key[1] ?? key[2] ?? key[3]!).trim();
      const keys = levels.get(depth)!;
      if (keys.has(name)) issue(index + 1, "Duplicate YAML sibling key");
      keys.add(name);
    }
    const scalar = item.slice(key?.[0].length ?? 0);
    if (/^[>|][+-]?\d?(?: |$)/.test(scalar)) block = depth;
    if ((scalar.startsWith('"') && !/^"(?:[^"\\]|\\.)*"/.test(scalar)) ||
        (scalar.startsWith("'") && !/^'(?:[^']|'')*'(?:\s|$)/.test(scalar))) {
      issue(index + 1, "Unterminated YAML scalar quote");
    }
  }
}

const bareKey = /^[\w-]+(?:\s*\.\s*[\w-]+)*$/;
const number = /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[Ee][+-]?\d(?:_?\d)*)?$/;
type Verdict = "ok" | "unsupported" | "invalid";

// Check local literal shapes and separators without constructing a TOML object.
function literal(input: string, depth = 0): Verdict {
  if (depth > 32) return "unsupported";
  if (!input) return "invalid";
  const end = input[0] === "[" ? "]" : input[0] === "{" ? "}" : "";
  if (!end) {
    if (/^(?:true|false|'[^']*'|"(?:[^"\\]|\\(?:[btnfr"\\]|u[\da-fA-F]{4}|U[\da-fA-F]{8}))*")$/.test(input) || number.test(input)) return "ok";
    return /^(?:\d{4}-\d\d-|\d\d:|0[box]|[+-]?(?:inf|nan)$)/.test(input) ? "unsupported" : "invalid";
  }
  if (!input.endsWith(end)) return "invalid";
  const inner = input.slice(1, -1).trim();
  if (!inner) return "ok";
  let start = 0, nested = 0;
  const keys = new Set<string>();
  for (const token of (inner + ",").matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'|[\[\]{},'"]/g)) {
    const s = token[0];
    if (s === "'" || s === '"') return "invalid";
    if (s === "[" || s === "{") nested++;
    if (s === "]" || s === "}") nested--;
    if (nested < 0) return "invalid";
    if (s !== "," || nested) continue;
    let part = inner.slice(start, token.index).trim();
    if (start === inner.length && end === "]") return "ok";
    if (end === "}") {
      const eq = part.indexOf("=");
      const key = part.slice(0, eq).trim();
      if (eq < 1 || keys.has(key)) return "invalid";
      if (!bareKey.test(key)) return "unsupported";
      keys.add(key);
      part = part.slice(eq + 1).trim();
    }
    const check = literal(part, depth + 1);
    if (check !== "ok") return check;
    start = token.index + 1;
  }
  return nested ? "invalid" : "ok";
}

export function tomlSubset(lines: string[], issue: Issue): Set<string> | undefined {
  const keys = new Set<string>(), tables = new Set<string>();
  let table = "", complete = true;
  for (const [index, raw] of lines.entries()) {
    const unsupported = () => issue(index + 1, "TOML construct not-validated", true);
    if (raw.length > 65536 || /"""|'''/.test(raw)) {
      unsupported();
      return;
    }
    const line = raw.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|#.*$/g, s => s.startsWith("#") ? "" : s).trim();
    if (!line) continue;
    const bad = () => {
      complete = false;
      issue(index + 1, "Malformed or duplicate TOML table, key or value");
    };
    if (/^(?:\[\[|["']|\[\s*["'])/.test(line)) {
      unsupported();
      return;
    }
    if (line.startsWith("[")) {
      if (/["']/.test(line)) { unsupported(); return; }
      table = line.slice(1, -1).trim().replace(/\s*\.\s*/g, ".");
      if (!line.endsWith("]") || !bareKey.test(table) || tables.has(table) || keys.has(table)) bad();
      tables.add(table);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq > 0 && /["']/.test(line.slice(0, eq))) { unsupported(); return; }
    const name = line.slice(0, eq).trim().replace(/\s*\.\s*/g, ".");
    const key = table ? table + "." + name : name;
    const value = line.slice(eq + 1).trim();
    if (eq < 1 || !bareKey.test(name) || keys.has(key) || tables.has(key)) {
      bad();
      continue;
    }
    if (value.startsWith("[") && !value.endsWith("]") && index + 1 < lines.length) {
      unsupported();
      return;
    }
    keys.add(key);
    const result = literal(value);
    if (result === "unsupported") {
      unsupported();
      return;
    }
    if (result === "invalid") bad();
  }
  return complete ? keys : undefined;
}
