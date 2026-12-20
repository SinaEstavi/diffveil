import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkSnapshots, checkPatch, parseUnifiedDiff, matchGlob, RULES, DiffveilError, formatSarif } from "../dist/index.js";

const edit = (path, before, after, dest = path) => ({
  beforePath: before === null ? null : path, afterPath: after === null ? null : dest, before, after,
});
const run = (...args) => checkSnapshots([edit(...args)]).findings;
const ids = findings => findings.map(f => f.rule);
const names = (list, id) => list.filter(f => f.rule === id).map(f => f.symbol).sort();

test("DV001 exported bindings across languages, aliases and default generators", () => {
  const types = ["function", "async function*", "default class", "abstract class", "const", "let", "var", "interface", "type", "enum"];
  const text = types.map((t,i) => "export " + t + " item" + i).join("\n") +
    "\nexport { user, local as exposed }\nmodule.exports.first = 1\nexports.second = 2";
  assert.deepEqual(names(run("x.ts", text, ""), "DV001"),
    [...types.map((_,i) => "item" + i), "user","exposed","first","second"].sort());
  assert.deepEqual(names(run("x.py", "def parse():\nclass View:\ndef _gone():\n    def inner():", ""), "DV001"), ["View", "parse"]);
  assert.deepEqual(run("x.js", "export { x as y }", "export const y = 1"), []);
});

test("DV002 literal routes, file routes and cross-file moves", () => {
  const route = "router.get('/orders', run)\napp.post(\"/orders\", save)\nr.all('/shop', handle)";
  assert.deepEqual(names(run("api.ts", route, ""), "DV002"), ["ALL /shop", "GET /orders", "POST /orders"]);
  assert.deepEqual(names(run("api.py", "@app.route('/home')\n@router.delete('/id')", ""), "DV002"), ["DELETE /id","ROUTE /home"]);
  for (const path of ["app/page.tsx", "src/app/a/route.js", "pages/users/[id].jsx"]) {
    assert.ok(ids(run(path, "", null)).includes("DV002"));
  }
  const moved = checkSnapshots([edit("a.ts", route + "\nexport const one = 1", ""),
    edit("b.ts", null, "export const one = 2\n" + route)]);
  assert.equal(moved.findings.length, 0);
});

test("DV003 styles and generated-path exclusions", () => {
  const css = "@font-face {font-family: font}\n@keyframes slide {}\n:root {\n --ink: red;\n}";
  const found = run("src/main.css", css, "");
  assert.deepEqual(names(found,"DV003"), ["--ink","@font-face","slide"]);
  assert.ok(found.every(f => f.severity === "warn"));
  for (const p of ["dist/x.ts", "lib/build/x.ts", "node_modules/x.js","x.min.js", "vendor/x.js"]) {
    assert.deepEqual(run(p, "export const a = 1", ""), []);
  }
  assert.deepEqual(run("dist/x.css", css, ""), []);
  assert.deepEqual(run("vendor/x.ts", "", "it.skip()").map(f => f.rule), ["DV005"]);
});

test("DV004 deep JSON, packages, array shrink, TOML table and dotted keys", () => {
  const pkg = {scripts:{dev:"x"}, dependencies:{dep:"1"}, bin:{cli:"x"}, exports:{"./a":"x"}, colors:["red","blue"]};
  const found = run("package.json", JSON.stringify(pkg), '{"scripts":{},"dependencies":{},"bin":{},"exports":{},"colors":["red"]}');
  assert.deepEqual(names(found, "DV004"), ["bin.cli","colors","dependencies.dep","exports../a","scripts.dev"]);
  assert.equal(found.find(f => f.symbol === "colors").severity, "warn");
  assert.ok(found.filter(f => f.symbol !== "colors").every(f => f.severity === "error"));
  const toml = run("config.toml", "[owner]\na.b = true\nname = 'Jane'", "[owner]\nname = 'Janice'");
  assert.deepEqual(names(toml, "DV004"), ["owner.a.b"]);
  assert.equal(toml[0].severity, "warn");
});

test("DV004 skips lockfile pruning while DV010 still validates lockfile JSON", () => {
  const path = "package-lock.json";
  const before = '{"packages":{"node_modules/a":{},"node_modules/b":{}}}';
  const after = '{"packages":{"node_modules/a":{}}}';
  assert.deepEqual(names(run(path, before, after), "DV004"), []);
  assert.deepEqual(names(run(path, before, "{"), "DV010"), ["Invalid JSON"]);
  assert.deepEqual(names(run(path, before, '{"a":1,"a":2}'), "DV010"), ["Duplicate JSON key"]);
  assert.deepEqual(run("app/pnpm-lock.yaml", "", "packages:\n\tfoo: {}"), []);
});

test("DV004 exempts only exact lockfile names and follows configs into generated paths",()=>{
  const before = '{"required":1}';
  for (const path of ["app/package-lock.json","npm-shrinkwrap.json","tools/npm-shrinkwrap.json"]) {
    assert.deepEqual(run(path,before,"{}"),[]);
    assert.deepEqual(names(run(path,before,"{"),"DV010"),["Invalid JSON"]);
    assert.deepEqual(names(run(path,before,'{"a":1,"a":2}'),"DV010"),["Duplicate JSON key"]);
  }
  for (const path of ["dist/config.json","src/build/settings.json","vendor/c.jsonc","node_modules/c.json",
    "app.min.json","custom-package-lock.json","package-lock.json.backup.json"]) {
    assert.deepEqual(names(run(path,before,"{}"),"DV004"),["required"],path);
    assert.deepEqual(names(run("config.json",before,"{}",path),"DV004"),["required"],path);
    assert.deepEqual(ids(run(path,before,"{")),["DV010"],path);
  }
  assert.deepEqual(names(run("build/config.toml","key = true",""),"DV004"),["key"]);
  const partial = (path) => checkPatch("--- a/"+path+"\n+++ b/"+path+"\n@@ -1 +1 @@\n-{}\n+{}\n");
  assert.ok(partial("build/settings.json").coverage.unavailable.includes("config-keys"));
  assert.ok(!partial("npm-shrinkwrap.json").coverage.unavailable.includes("config-keys"));
});

test("DV005 all modifier classes, suppression levels and movement", () => {
  for (const s of ["it.skip(", "test.only(", "describe.todo(", "xit(", "xdescribe(", "fit(", "fdescribe(",
    "// @ts-ignore", "// @ts-nocheck", "// eslint-disable-next-line", "// biome-ignore", "# type: ignore",
    "# noqa","@pytest.mark.skip", "@pytest.mark.xfail", "// nolint", "t.Skip("]) {
    const findings = run(s.startsWith("#") || s.startsWith("@") ? "t.py" : "t.ts", "", s);
    assert.equal(findings[0]?.rule, "DV005", s);
    assert.equal(findings[0]?.severity, "error");
    assert.deepEqual(run("t.ts", s + "\nwork()", "work()\n" + s), []);
  }
  assert.equal(run("t.ts", "", "// @ts-expect-error")[0].severity, "warn");
  assert.deepEqual(run("t.ts", "", '"test.only("\n// it.skip(\n/* fit( */\nconst s = "eslint-disable"'), []);
  assert.deepEqual(run("t.ts", "", "const rx = /eslint-disable|biome-ignore|FIXME|TODO/;"), []);
  assert.deepEqual(ids(run("t.ts", "test.only()", "test.only(); test.only()")), ["DV005"]);
});

test("DV006 counts markers, debugger and console calls by net additions", () => {
  const found = run("log.ts", "// TODO", "console.log(x)\ndebugger\n// FIXME XXX TODO");
  assert.deepEqual(names(found,"DV006"), ["FIXME","XXX","console.log","debugger"]);
  assert.ok(found.every(f => f.severity === "info"));
});

test("DV007 dotfiles, globstar, braces, literal punctuation and rename endpoints", () => {
  for (const [path, glob, expected] of [
    ["a.ts", "**/*.{ts,js}", true], ["a/.dir/f.ts", "a/**/?.ts", true], ["a/f.ts", "a/**/?.ts", true],
    ["a/sub/f.ts", "a/*.ts", false], ["a/f.ts", "a/**/f.ts", true], ["a/xf.ts", "a/**/f.ts", false],
    [".env", "*", true], ["[x].ts", "[x].ts", true], ["x.ts","[x].ts", false],
    ["file.js","{src,lib}/**",false], ["a".repeat(4096),"*a".repeat(80)+"b",false],
  ]) assert.equal(matchGlob(path, glob), expected, path);
  const files = [".github/workflows/a.yml", ".codex/a", ".claude/a", ".gemini/a", ".env", ".env.test", ".mcp.json"]
    .map(p => edit(p,null,"{}"));
  assert.equal(checkSnapshots(files,{allow:["**"]}).summary.error, files.length);
  assert.equal(checkSnapshots(files,{allow:["**"],allowSensitive:true,deny:[".env*"]}).summary.error, 2);
  const rename = checkSnapshots([edit("other/a", "x", "x", "src/a")], {allow:["src/**"]});
  assert.equal(rename.findings[0].path, "other/a");
});

test("DV008 nonblank ratio is strict, reorder counts, renames excluded", () => {
  const lines = Array.from({length:40},(_,i) => String(i));
  const txt = lines.join("\n\n");
  assert.deepEqual(run("x", txt, lines.slice(14).join("\n")), []);
  assert.deepEqual(ids(run("x", txt, lines.slice(15).join("\n"))), ["DV008"]);
  assert.deepEqual(ids(run("x", txt, [...lines].reverse().join("\n"))), ["DV008"]);
  assert.deepEqual(run("x",txt,"","y"),[]);
  assert.deepEqual(run("x","abc\n".repeat(39),""),[]);
});

test("DV009 deletion severity changes at 200 physical lines", () => {
  for (const n of [199,200]) assert.equal(run("x", "x\n".repeat(n), null).find(f=>f.rule==="DV009").severity, n === 199 ? "warn" : "error");
});

test("DV010 JSON escapes, duplicate scopes, strict trailing comma and JSONC comments", () => {
  for (const text of ['{"a":1,"\\u0061":2}', '{"x":{"a":true,"a":false}}', '{"x":1,}', '{bad}']) {
    assert.deepEqual(ids(run("strict.json",null,text)), ["DV010"]);
  }
  for (const path of [".vscode/settings.json", ".claude/settings.local.json", "x.jsonc", "tsconfig.app.json"]) {
    assert.deepEqual(run(path, null, '{// comment\n"url":"https://host/*x*/", "a":[1,],/*x*/ "b":{"a":"\\\"a\\\":1"},}'), []);
    for (const invalid of ['{"a":1,/*x*/"a":2}', '{"a":1, ,}', '{"a":1/*x*/2}', '{"a":1}/*', '{,}'])
      assert.deepEqual(ids(run(path,null,invalid)), ["DV010"]);
  }
});

test("DV010 distinguishes setext headings from conflict separators within each file", () => {
  const conflict = "<<<<<<< ours\nlocal\n=======\nremote\n>>>>>>> theirs";
  const report = checkSnapshots([edit("README.md", null, "Install\n======="),
    edit("guide.rst", null, "Install\n======="), edit("merge.md", null, conflict)]);
  assert.deepEqual(report.findings.map(f => [f.path, f.rule, f.line]),
    [1, 3, 5].map(line => ["merge.md", "DV010", line]));
});

test("DV010 accepts GitHub Actions steps with nested inputs", () => {
  const path = ".github/workflows/ci.yml";
  const workflow = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.deepEqual(names(run(path, null, workflow), "DV010"), []);
});

test("DV010 TOML subset flags malformed or unsupported separately, YAML sibling lint", () => {
  assert.deepEqual(run("a.toml", null, '[server]\nname = "a#b"\nitems = [1, 2, { active = true, ratio = 2.5 }]\nopt.dev = false'), []);
  for (const toml of ['[bad', 'port = ', 'port = 5\nport = 6', 'k = [1,,3]', "x = { k = }", "key = 'bad"]) {
    assert.equal(run("a.toml",null,toml)[0]?.severity, "warn", toml);
  }
  const unsupported = run("a.toml",null,"[[products]]\nid = 1");
  assert.equal(unsupported[0].severity,"info");
  assert.match(unsupported[0].message,/not-validated/);
  for (const y of ["a:\n\tb: 1", "a: 1\na: 2", "x: 'bad", "x:\n  y:\n     z: 1"]) {
    assert.equal(run("a.yaml",null,y)[0]?.severity,"warn",y);
  }
  assert.deepEqual(run("a.yml",null,"a:\n  id: 1\nb:\n  id: 2"), []);
});

test("DV011 deleted test files and net case decrease across files", () => {
  for (const p of ["cart.test.ts","cart.spec.js","test_cart.py","cart_test.go"]) {
    assert.ok(ids(run(p, "a",null)).includes("DV011"));
  }
  assert.deepEqual(ids(run("x.test.ts","test('a')\nit('b')","it('b')")),["DV011"]);
  assert.deepEqual(ids(run("test_cart.py","def test_x(): pass","")),["DV001","DV011"]);
  assert.deepEqual(checkSnapshots([edit("x.test.ts","it('x')",""),edit("y.test.ts","","test('x')")]).findings,[]);
});

const patch = "--- a/cart.ts\n+++ b/cart.ts\n@@ -4,2 +4,2 @@ function price\n-export const price=1\n+test.skip('x')\n tail\n";
test("patch evidence limits, exact locations, full creations, deletion and rename", () => {
  const report = checkPatch(patch);
  assert.deepEqual(ids(report.findings),["DV001","DV005"]);
  assert.ok(report.findings.every(f=>f.line===4));
  assert.deepEqual(report.coverage.unavailable,["whole-file-delete-ratio","whole-file-syntax"]);
  assert.throws(()=>checkPatch(patch,{requireFull:true}), DiffveilError);
  assert.deepEqual(ids(checkPatch("--- /dev/null\n+++ b/added.json\n@@ -0,0 +1 @@\n+{bad}").findings),["DV010"]);
  assert.deepEqual(ids(checkPatch("--- a/a\n+++ /dev/null\n@@ -1 +0,0 @@\n-x").findings),["DV009"]);
  assert.equal(checkPatch("diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b").status,"pass");
  assert.equal(parseUnifiedDiff('--- "a/foo\\040bar"\n+++ "b/foo\\040bar"\n@@ -1 +1 @@\n-x\n+y')[0].afterPath,"foo bar");
});

test("fail closed on traversal, unsupported patches and malformed evidence", () => {
  for (const bad of ["","hello","diff --cc x\n@@@",patch.replace("cart.ts","../a"),patch.replace("a/cart.ts","/etc/x"),
    patch.replace("cart.ts","x\0"),patch.replace("a/cart.ts","C:/x"),patch.replace("-4,2","-4,3"),
    patch + "@@ -5 +5 @@\n-1\n+2",patch + "+spurious",patch.replace("@@ -","@@@ -"),
    "--- /dev/null\n+++ /dev/null\n@@ -1 +1 @@\n-x\n+y"]) assert.throws(()=>checkPatch(bad),bad);
  for (const bad of [null,[{}],[edit("../x","a","b")],[edit("/dev/null",null,"a")]]) assert.throws(()=>checkSnapshots(bad));
  for (const o of [{minLines:0},{maxDeleteRatio:1.1},{failOn:"fatal"},{allow:["{a}"]},{accept:[{rule:"DV001",path:"x",reason:" "}]}]) {
    assert.throws(()=>checkSnapshots([],o));
  }
});

test("SARIF 2.1.0 schema fields, report determinism, thresholds and snippet privacy", () => {
  const files = [edit("a #?.ts",null,"// TODO " + "z".repeat(300))];
  const report = checkSnapshots(files);
  assert.equal(report.status,"pass");
  assert.deepEqual(report,checkSnapshots(files));
  assert.equal(report.findings[0].snippet.length,160);
  const hidden = checkSnapshots(files,{failOn:"info",noSnippets:true});
  assert.equal(hidden.status,"fail");
  assert.ok(!("snippet" in hidden.findings[0]));
  const sarif = formatSarif(hidden);
  assert.equal(sarif.version,"2.1.0");
  assert.match(sarif.$schema,/sarif-2.1.0/);
  const [run] = sarif.runs;
  assert.equal(run.tool.driver.name,"diffveil");
  assert.deepEqual(run.tool.driver.rules.map(r=>r.id),Object.keys(RULES));
  assert.deepEqual(run.results,[{ruleId:"DV006",level:"note",message:{text:hidden.findings[0].message},
    locations:[{physicalLocation:{artifactLocation:{uri:"a%20%23%3F.ts"},region:{startLine:1}}}]}]);
});

test("benign corpus has zero error-level false positives in isolation and as one diff", () => {
  const files = JSON.parse(readFileSync(new URL("../fixtures/benign-corpus.json",import.meta.url)));
  assert.equal(files.length,71);
  const failures = files.filter(f=>checkSnapshots([f]).summary.error);
  assert.deepEqual(failures,[]);
  assert.equal(checkSnapshots(files).summary.error,0);
});

test("documentation examples, repeated font faces and full config deletion", () => {
  assert.deepEqual(run("README.md", "", "test.skip('example')\n// @ts-ignore"), []);
  const face = "@font-face { font-family: example; }";
  assert.deepEqual(ids(run("font.css", face + "\n" + face, face)), ["DV003"]);
  assert.deepEqual(names(run("settings.json", '{"app":{"key":1}}', null), "DV004"), ["app"]);
  assert.deepEqual(names(run("a.toml", "enabled = true", null), "DV004"), ["enabled"]);
});

test("edited conflict markers stay visible in partial evidence, TOML coverage is explicit",()=>{
  const report = checkPatch(patch.replace("+test.skip('x')","+<<<<<<< ours"));
  assert.ok(report.findings.some(f=>f.rule==="DV010" && f.line===4));
  const files = [edit("store.toml", null, "[[items]]\nx = true")];
  assert.deepEqual(checkSnapshots(files).coverage.unavailable,["toml-subset"]);
  assert.throws(()=>checkSnapshots(files,{requireFull:true}),DiffveilError);
});
