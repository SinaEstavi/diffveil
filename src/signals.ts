import { ensure, type Rule, type Severity } from "./types.js";

export interface Signal {
  rule: Rule;
  severity: Severity;
  name: string;
  line: number;
  text: string;
}
export const lockfile = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|composer\.lock|Cargo\.lock|poetry\.lock)$/;
export const generated = /(?:^|\/)(?:dist|build|vendor|node_modules)\/|\.min\./;
export const testFile = /(?:\.(?:test|spec)\.[^/]+|(?:^|\/)test_[^/]*\.py|_test\.go)$/;
export function fileRoute(path: string) {
  const m = /(?:^|\/)(?:app\/(.*?)(?:page|route)|pages\/(.+))\.[jt]sx?$/.exec(path);
  if (!m || generated.test(path) || (m[1] && !m[1].endsWith("/"))) return;
  return "/" + (m[1] ?? m[2]!).replace(/(^|\/)index$/, "").replace(/\/$/, "");
}

const exported = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\s*\*\s*|(?:function|abstract\s+class|class|const|let|var|interface|type|enum)\s+)([$\w]+)/g;
const cjs = /\b(?:module\.)?exports\.([$\w]+)\s*=(?!=)/g;
const pyExport = /^(?:async\s+)?(?:def|class)\s+([a-zA-Z]\w*)/g;
const jsRoute = /\b(?:app|router|r)\.(get|post|put|patch|delete|all)\s*\(\s*(['"])([^'"\r\n]*)\2/g;
const pyRoute = /@(?:app|router)\.(get|post|put|patch|delete|route)\s*\(\s*(['"])([^'"\r\n]*)\2/g;
const modifiers = /\b(?:(?:it|test|describe)\.(?:skip|only|todo)|xit|xdescribe|fit|fdescribe|t\.Skip)\s*\(|@pytest\.mark\.(?:skip|xfail)\b/g;
const suppress = /@ts-(?:ignore|nocheck|expect-error)\b|eslint-disable\b|biome-ignore\b|#\s*type:\s*ignore\b|#\s*noqa\b|\/\/\s*nolint\b/g;
const debug = /\bconsole\.log\s*\(|\bdebugger\b|\b(?:TODO|FIXME|XXX)\b/g;

// Mask literals and comments separately so comment directives remain visible.
// This is a lexical heuristic. Multiline templates and language grammars are
// deliberately outside the contract.
function mask(line: string, python: boolean, block: boolean) {
  const re = python ? /#.*$|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)/g :
    /(=\s*)\/(?![/*])(?:[^/\\]|\\.)+\/[a-z]*|\/\/.*$|\/\*|\*\/|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|\x60(?:[^\x60\\]|\\.)*(?:\x60|$)/g;
  let code = "", directives = "", last = 0;
  while (last < line.length) {
    if (block) {
      const end = line.indexOf("*/", last);
      const stop = end < 0 ? line.length : end + 2;
      code += " ".repeat(stop - last);
      directives += line.slice(last, stop);
      last = stop;
      block = end < 0;
      continue;
    }
    re.lastIndex = last;
    const token = re.exec(line);
    if (!token) break;
    const assignment = token[1] ?? "";
    const prefix = line.slice(last, token.index) + assignment;
    const s = token[0].slice(assignment.length);
    block = s === "/*";
    code += prefix + " ".repeat(s.length);
    directives += prefix + (block || s.startsWith("//") || s.startsWith("#") ? s : " ".repeat(s.length));
    last = re.lastIndex;
  }
  return { code: code + line.slice(last), directives: directives + line.slice(last), block };
}

export function signals(path: string, lines: string[], numbers?: number[]) {
  const structural = new Map<string, Signal>();
  const counts = new Map<string, { sample: Signal; count: number }>();
  const js = /\.[mc]?[jt]sx?$/.test(path), py = /\.py$/.test(path);
  const css = /\.(?:css|scss|less)$/.test(path), skip = generated.test(path);
  const prose = /\.(?:md|rst|adoc)$/i.test(path);
  let faces = 0;
  let block = false, list = false, root = false, tests = 0;
  let testLine = 1;
  for (const [i, text] of lines.entries()) {
    const line = numbers?.[i] ?? i + 1;
    const { code, directives, block: next } = mask(text, py, block);
    block = next;
    const add = (rule: Rule, severity: Severity, name: string) => {
      ensure(structural.size < 50000, "Symbol budget exceeded");
      const key = rule + ":" + name;
      const sample = { rule, severity, name, line, text };
      if (rule === "DV005" || rule === "DV006") {
        const entry = counts.get(key);
        if (entry) entry.count++;
        else counts.set(key, { sample, count: 1 });
      } else if (!structural.has(key)) structural.set(key, sample);
    };
    if (!skip && (js || py)) {
      for (const m of code.matchAll(py ? pyExport : exported)) add("DV001", "error", m[1]!);
      if (js) {
        for (const m of code.matchAll(cjs)) add("DV001", "error", m[1]!);
        let start = list ? 0 : code.search(/\bexport\s+(?:type\s+)?\{/);
        if (start !== -1) {
          if (!list) start = code.indexOf("{", start) + 1;
          const end = code.indexOf("}", start);
          list = end === -1;
          for (const field of code.slice(start, list ? undefined : end).split(",")) {
            const alias = /^(?:type\s+)?(?:[$\w]+\s+as\s+)?([$\w]+)$/.exec(field.trim());
            if (alias) add("DV001", "error", alias[1]!);
          }
        }
      }
      for (const m of text.matchAll(py ? pyRoute : jsRoute)) {
        if (code[m.index] !== " ") add("DV002", "error", m[1]!.toUpperCase() + " " + m[3]!);
      }
    }
    if (!skip && css) {
      for (const m of code.matchAll(/@keyframes\s+([\w-]+)|@font-face\b|:root\s*\{|}|(--[\w-]+)\s*:/g)) {
        if (m[1]) add("DV003", "warn", m[1]);
        else if (m[0] === "@font-face") {
          faces++;
          add("DV003", "warn", "@font-face");
        }
        else if (m[0].startsWith(":root")) root = true;
        else if (m[0] === "}") root = false;
        else if (root && m[2]) add("DV003", "warn", m[2]);
      }
    }
    // Plain documentation may quote the exact failing test or directive.
    if (prose) continue;
    for (const m of code.matchAll(modifiers)) add("DV005", "error", m[0].replace(/\s*\($/, ""));
    const first = directives.search(/\S/);
    for (const m of directives.matchAll(suppress)) {
      // Require a comment or standalone directive in JS. Regexes and
      // identifiers mentioning a suppression are not directives.
      if (js && code[m.index] !== " " && m.index !== first) continue;
      add("DV005", m[0] === "@ts-expect-error" ? "warn" : "error", m[0].replace(/\s/g, ""));
    }
    for (const m of directives.matchAll(debug)) {
      if (code[m.index] !== " " || /^[A-Z]/.test(m[0])) add("DV006", "info", m[0].replace(/\s*\($/, ""));
    }
    if (js || py || testFile.test(path)) {
      for (const _ of code.matchAll(/\b(?:it|test)\s*\(|^\s*(?:async\s+)?def\s+test_/g)) {
        if (!tests++) testLine = line;
      }
    }
  }
  return { structural, counts, tests, testLine, faces };
}
