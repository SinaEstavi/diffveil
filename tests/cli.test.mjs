import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";

const run = (args,input="") => spawnSync(process.execPath,["dist/cli.js",...args],{input,encoding:"utf8"});
const patch = "--- a/t.js\n+++ b/t.js\n@@ -1 +1 @@\n-x\n+// @ts-expect-error\n";
const stdin = ["check","--diff-file","-"];
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),"diffveil-package-"));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}

test("CLI patch stdin, threshold, JSON envelope, SARIF, no snippets, require-full",()=>{
  const ok = run([...stdin,"--json","--no-snippets"],patch);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(ok.stderr,"");
  const report = JSON.parse(ok.stdout);
  assert.deepEqual(Object.keys(report),["schemaVersion","tool","version","status","coverage","summary","findings"]);
  assert.equal(report.schemaVersion,1);
  assert.equal(report.tool,"diffveil");
  assert.equal(report.version,"0.1.1");
  assert.equal(report.findings[0].severity,"warn");
  assert.ok(!("snippet" in report.findings[0]));
  const sarif = run([...stdin,"--fail-on","warn","--format","sarif"],patch);
  assert.equal(sarif.status,1);
  assert.equal(JSON.parse(sarif.stdout).runs[0].results[0].level,"warning");
  const failed = run([...stdin,"--require-full","--json"],patch);
  assert.equal(failed.status,2);
  assert.match(failed.stderr,/coverage/);
  assert.equal(JSON.parse(failed.stdout).status,"error");
});

test("CLI snapshot file, repeated globs and numeric options",t=>{
  const file = join(temp(t),"changes.json");
  writeFileSync(file,JSON.stringify([{beforePath:"x.js",afterPath:"x.js",before:"one\ntwo\n",after:"two\n"}]));
  const result = run(["check","--snapshots",file,"--min-lines","2","--max-delete-ratio",".4",
    "--allow","foo/**","--allow","*.js","--deny","*.md","--deny","*.ts","--format","json"]);
  assert.equal(result.status,1,result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.findings.map(f=>f.rule),["DV008"]);
  assert.deepEqual(report.coverage.unavailable,[]);
});

test("CLI invalid input and bounds fail closed, help and version are discoverable",()=>{
  for (const args of [["--min-lines","0"],["--min-lines","1.1"],["--max-delete-ratio","1.01"],
    ["--max-delete-ratio","NaN"],["--format","yaml"],["--fail-on","critical"],["--staged"],["--base","HEAD"],
    ["--snapshots","x"],["--allow",""],["--unknown"]]) assert.equal(run([...stdin,...args],patch).status,2,args.join(" "));
  assert.equal(run(stdin,"not a patch").status,2);
  assert.equal(run(["check","--snapshots","missing-file.json"]).status,2);
  assert.equal(run(["--version"]).stdout.trim(),"0.1.1");
  assert.match(JSON.parse(run(["--help","--json"]).stdout).usage,/--require-full/);
});

test("demo parity, offline permission boundary and SARIF 2.1.0 emitted schema subset",()=>{
  const start = performance.now();
  const text = execFileSync(process.execPath,["--permission","--allow-fs-read=./dist","dist/cli.js","demo"],{encoding:"utf8"});
  assert.ok(performance.now()-start < 1000);
  assert.ok(readFileSync("README.md","utf8").includes("\n"+text+"```"));
  assert.equal(run(["demo"]).stdout,text);
  assert.equal(JSON.parse(run(["demo","--json"]).stdout).status,"fail");
  const doc = JSON.parse(run(["demo","--format","sarif"]).stdout);
  assert.deepEqual(Object.keys(doc).sort(),["$schema","runs","version"]);
  assert.equal(doc.version,"2.1.0");
  assert.ok(Array.isArray(doc.runs) && doc.runs.length);
  for (const r of doc.runs) {
    assert.equal(typeof r.tool.driver.name,"string");
    const ids = new Set(r.tool.driver.rules.map(rule => rule.id));
    assert.equal(ids.size,11);
    assert.equal(r.results.length,3);
    for (const f of r.results) {
      assert.ok(ids.has(f.ruleId));
      assert.ok(["error","warning","note"].includes(f.level));
      assert.equal(typeof f.message.text,"string");
      assert.equal(f.locations.length,1);
      const loc = f.locations[0].physicalLocation;
      assert.equal(typeof loc.artifactLocation.uri,"string");
      assert.ok(Number.isInteger(loc.region.startLine) && loc.region.startLine >= 1);
      assert.equal(typeof loc.region.snippet.text,"string");
    }
  }
});

test("offline npm pack consumer imports public API and executes installed bin",t=>{
  const dir = temp(t);
  const npm = (cwd,...args)=>execFileSync("npm", [...args,"--offline","--ignore-scripts","--no-audit","--no-fund"],{
    cwd,encoding:"utf8",env:{...process.env,npm_config_cache:join(dir,"cache"),npm_config_offline:"true"},
  });
  const parsed = JSON.parse(npm(process.cwd(),"pack","--json","--pack-destination",dir));
  const packed = Array.isArray(parsed) ? parsed[0] : (parsed && typeof parsed.filename === "string") ? parsed : Object.values(parsed ?? {})[0];
  assert.ok(packed && typeof packed.filename === "string");
  assert.equal(packed.version,"0.1.1");
  const lock = JSON.parse(readFileSync("package-lock.json"));
  assert.equal(lock.version,packed.version);
  assert.equal(lock.packages[""].version,packed.version);
  assert.equal(JSON.parse(readFileSync("agents.json")).version,packed.version);
  assert.ok(readFileSync("CITATION.cff","utf8").includes('version: "'+packed.version+'"'));
  assert.ok(readFileSync("docs/public-facts-sheet.md","utf8").startsWith("# diffveil "+packed.version+"\n"));
  for (const path of ["dist/index.d.ts","dist/cli.js","SKILL.md","agents.json","llms.txt","CITATION.cff",
    "CHANGELOG.md","docs/public-facts-sheet.md","docs/fp-corpus.md","docs/claims.md"]) {
    assert.ok(packed.files.some(f=>f.path===path),path);
  }
  writeFileSync(join(dir,"package.json"),'{"private":true,"type":"module"}');
  npm(dir,"install",join(dir,packed.filename));
  const consumer = [
    'import * as d from "diffveil";',
    'import assert from "node:assert/strict";',
    'for (const k of ["checkPatch","checkSnapshots","checkRepo","parseUnifiedDiff","matchGlob","formatSarif","formatText","DiffveilError"]) assert.equal(typeof d[k],"function");',
    'assert.equal(d.checkSnapshots([]).status,"pass");',
    'assert.equal(Object.keys(d.RULES).length,11);',
  ].join("\n");
  execFileSync(process.execPath,["--input-type=module","-e",consumer],{cwd:dir});
  const bin = join(dir,"node_modules/.bin/diffveil");
  assert.equal(execFileSync(bin,["--version"],{cwd:dir,encoding:"utf8"}).trim(),"0.1.1");
  assert.deepEqual(JSON.parse(readFileSync(join(dir,"node_modules/diffveil/package.json"))).dependencies,{});
});
