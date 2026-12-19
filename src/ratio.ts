import { ensure } from "./types.js";

export function linesOf(text: string | null) {
  if (!text) return [];
  const lines = text.split(/\r?\n/, 500002);
  if (lines.at(-1) === "") lines.pop();
  ensure(lines.length <= 500000, "File line limit exceeded");
  return lines;
}

// Myers shortest edit script, keeping only the frontier. Strip shared ends
// and lines impossible to match before spending the bounded search budget.
export function deletedLines(old: string[], next: string[]) {
  let start = 0, end = old.length, tail = next.length;
  while (start < end && start < tail && old[start] === next[start]) start++;
  while (start < end && start < tail && old[end - 1] === next[tail - 1]) { end--; tail--; }
  const left = old.slice(start, end), right = next.slice(start, tail);
  const after = new Set(right), before = new Set(left);
  const a = left.filter(x => after.has(x)), b = right.filter(x => before.has(x));
  const removed = left.length - a.length;
  if (!a.length) return removed;
  const limit = a.length + b.length;
  const frontier = new Int32Array(2 * limit + 3);
  let budget = 16_000_000;
  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      ensure(--budget > 0, "Deletion comparison budget exceeded");
      const i = k + limit + 1;
      let x = k === -d || (k !== d && frontier[i - 1]! < frontier[i + 1]!) ?
        frontier[i + 1]! : frontier[i - 1]! + 1;
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++; budget--; }
      if (x >= a.length && y >= b.length) return removed + (d + a.length - b.length) / 2;
      frontier[i] = x;
    }
  }
  throw new Error("Unreachable edit distance");
}
