import { ensure } from "./types.js";

// Bounded alternatives, then a Thompson-style frontier. Each state is visited
// at most once per input character, including the zero-directory **/ branch.
function expand(pattern: string): string[] {
  ensure(typeof pattern === "string" && pattern.length > 0 && pattern.length <= 512 &&
    !/[\0\\]|^\/|(^|\/)\.\.(\/|$)/.test(pattern), "Invalid glob");
  let variants = [""];
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    ensure(ch !== "}", "Unmatched glob brace");
    if (ch !== "{") {
      variants = variants.map(v => v + ch);
      continue;
    }
    const end = pattern.indexOf("}", i);
    const parts = pattern.slice(i + 1, end).split(",");
    ensure(end > i && parts.length > 1 && parts.every(p => p && !p.includes("{")) &&
      parts.length * variants.length <= 64, "Invalid or excessive brace alternatives");
    variants = variants.flatMap(v => parts.map(p => v + p));
    i = end;
  }
  return variants;
}
function compile(pattern: string, budget: { remaining: number }) {
  const tokens = pattern.match(/\*\*\/|\*\*|./gsu)!;
  if (!pattern.includes("*") && !pattern.includes("?")) return (path: string) => path === pattern;
  return (path: string) => {
    let current = new Set([0]);
    let boundary = true;
    function close() {
      for (const i of current) {
        const t = tokens[i];
        if (t === "*" || t === "**" || (boundary && t === "**/")) current.add(i + 1);
      }
    }
    for (const ch of path) {
      close();
      budget.remaining -= current.size;
      ensure(budget.remaining >= 0, "Glob matching budget exceeded");
      const next = new Set<number>();
      for (const i of current) {
        const t = tokens[i];
        if (t === "**/" || t === "**" || (t === "*" && ch !== "/")) next.add(i);
        else if ((t === "?" && ch !== "/") || t === ch) next.add(i + 1);
      }
      if (!next.size) return false;
      current = next;
      boundary = ch === "/";
    }
    close();
    return current.has(tokens.length);
  };
}
export function matcher(patterns: string[]) {
  ensure(Array.isArray(patterns) && patterns.length <= 256, "Expected glob array (max 256)");
  const variants = patterns.flatMap(expand);
  ensure(variants.reduce((n, v) => n + v.length, 0) <= 8192, "Glob budget exceeded");
  const budget = { remaining: 32_000_000 };
  const matchers = variants.map(pattern => compile(pattern, budget));
  return (path: string) => matchers.some(match => match(path));
}
export function matchGlob(path: string, pattern: string): boolean {
  return matcher([pattern])(path);
}
