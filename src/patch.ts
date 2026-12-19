import { ensure, safePath, validateFiles, type FilePair } from "./types.js";

export interface Hunk {
  oldStart: number;
  newStart: number;
  before: string[];
  after: string[];
}
export interface Change extends FilePair {
  hunks?: Hunk[];
}

// Git's core.quotePath encodes non-ASCII bytes as octal sequences.
function unquote(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  ensure(/^"(?:[^"\\]|\\(?:[0-3][0-7]{2}|["\\abfnrtv]))*"$/.test(raw), "Invalid quoted filename");
  const bytes = Buffer.from(raw.slice(1, -1)).toString("latin1")
    .replace(/\\([0-3][0-7]{2}|.)/g, (_, code: string) =>
      code.length === 3 ? String.fromCharCode(parseInt(code, 8)) :
        '"\\\x07\b\f\n\r\t\v'['"\\abfnrtv'.indexOf(code)]!);
  return new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(bytes, "latin1"));
}
function fileName(raw: string, prefix = "") {
  const path = unquote(raw);
  const name = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
  safePath(name);
  return name;
}
function headerPath(raw: string, prefix: string) {
  const name = raw.slice(4).split("\t", 1)[0]!;
  return name === "/dev/null" ? null : fileName(name, prefix);
}

export function parseUnifiedDiff(input: string): Change[] {
  ensure(typeof input === "string" && input.trim() && !input.includes("\0"), "Empty or invalid patch");
  const lines = input.split(/\r?\n/, 500002);
  if (lines.at(-1) === "") lines.pop();
  ensure(lines.length <= 500000, "Patch line limit exceeded");
  const changes: Change[] = [];
  let i = 0;
  while (i < lines.length) {
    let from: string | null = null, to: string | null = null;
    let creation = false, deletion = false, modeChange = false, rename = false;
    if (lines[i]!.startsWith("diff --git ")) {
      const m = /^diff --git ("(?:[^"\\]|\\.)*"|a\/.+?) ("(?:[^"\\]|\\.)*"|b\/.+)$/.exec(lines[i++]!);
      ensure(m, "Invalid git header");
      from = fileName(m[1]!, "a/");
      to = fileName(m[2]!, "b/");
      while (i < lines.length && !lines[i]!.startsWith("--- ") && !lines[i]!.startsWith("diff --git ")) {
        const meta = lines[i++]!;
        if (/^new file mode [0-7]{6}$/.test(meta)) creation = true;
        else if (/^deleted file mode [0-7]{6}$/.test(meta)) deletion = true;
        else if (/^old mode [0-7]{6}$/.test(meta)) {
          ensure(/^new mode [0-7]{6}$/.test(lines[i++] ?? ""), "Missing mode");
          modeChange = true;
        } else if (meta.startsWith("rename from ")) {
          ensure(lines[i]?.startsWith("rename to ") && fileName(meta.slice(12)) === from &&
            fileName(lines[i++]!.slice(10)) === to, "Invalid rename");
          rename = true;
        } else ensure(/^(?:index [\da-f]+\.\.[\da-f]+(?: [0-7]{6})?|(?:dis)?similarity index (?:100|\d{1,2})%)$/.test(meta),
          "Unsupported diff metadata");
      }
      ensure(!(creation && deletion) && !(rename && (creation || deletion)) &&
        (rename ? from !== to : from === to), "Conflicting file metadata");
      if (creation) from = null;
      if (deletion) to = null;
    }
    const hunks: Hunk[] = [];
    if (lines[i]?.startsWith("--- ")) {
      const old = headerPath(lines[i++]!, "a/");
      ensure(lines[i]?.startsWith("+++ "), "Missing +++ header");
      const next = headerPath(lines[i++]!, "b/");
      ensure((old || next) && (!from || !old || from === old) && (!to || !next || to === next) &&
        (!creation || !old) && (!deletion || !next) && (!rename || (old && next)), "Conflicting patch paths");
      from = old;
      to = next;
      let oldEnd = 0, newEnd = 0;
      while (lines[i]?.startsWith("@@")) {
        const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]!);
        ensure(m, "Invalid or combined hunk");
        const a = Number(m[1]), b = Number(m[3]), n = Number(m[2] ?? 1), k = Number(m[4] ?? 1);
        const x = n ? a - 1 : a, y = k ? b - 1 : b;
        ensure(Number.isSafeInteger(x + n) && Number.isSafeInteger(y + k) && x >= oldEnd && y >= newEnd &&
          x - oldEnd === y - newEnd && (from || (!n && !x)) && (to || (!k && !y)),
          "Overlapping or inconsistent hunk ranges");
        oldEnd = x + n;
        newEnd = y + k;
        const before: string[] = [], after: string[] = [];
        let changed = false;
        while (before.length < n || after.length < k) {
          const line = lines[i++];
          ensure(line && /^[ +\-]/.test(line), "Truncated hunk");
          if (line[0] !== "+") before.push(line.slice(1));
          if (line[0] !== "-") after.push(line.slice(1));
          if (line[0] !== " ") changed = true;
          if (lines[i] === "\\ No newline at end of file") i++;
        }
        ensure(changed && before.length === n && after.length === k, "Invalid hunk counts");
        hunks.push({ oldStart: a, newStart: b, before, after });
      }
      ensure(hunks.length, "Missing patch hunk");
    } else ensure(rename || creation || deletion || modeChange, "Expected unified diff");
    ensure(changes.length < 20000, "Patch file limit exceeded");
    changes.push({
      beforePath: from, afterPath: to,
      before: from ? hunks.flatMap(h => h.before).join("\n") : null,
      after: to ? hunks.flatMap(h => h.after).join("\n") : null,
      hunks,
    });
  }
  validateFiles(changes.map(({ beforePath, afterPath, before, after }) => ({ beforePath, afterPath, before, after })));
  return changes;
}
