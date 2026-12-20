import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs, { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, renameSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRepo } from "../dist/index.js";

const cli = fileURLToPath(new URL("../dist/cli.js",import.meta.url));
const env = {PATH:process.env.PATH, HOME:process.env.HOME, LANG:"C", LC_ALL:"C", GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:"/dev/null"};
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),"diffveil-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo = join(root,"repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git",args,{cwd:repo,env,stdio:"pipe",encoding:"utf8"}).trim();
  const write = (name,text) => writeFileSync(join(repo,name), text);
  const run = (args,cwd=repo,input="",extra={}) => spawnSync(process.execPath,[cli,...args],{cwd,input,encoding:"utf8",env:{...env,...extra}});
  git("init","-q","-b","main");
  // Isolated synthetic history. No commits or refs in the source checkout.
  const importRevision = (message,code,parent="") =>
    "commit refs/heads/main\ncommitter Test Author <author@example.invalid> 1700000000 +0000\ndata " +
    message.length + "\n" + message + "\n" + parent + "M 100644 inline app.ts\ndata " +
    code.length + "\n" + code + "\n\n";
  execFileSync("git",["fast-import","--quiet"],{cwd:repo,env,stdio:"pipe",
    input: importRevision("initial","export const old = 1\n") + importRevision("current","export const current = 2\n")});
  git("read-tree","HEAD");
  git("checkout-index","--all","--force","-u");
  const advance = () => {
    // Import the exact index tree as a child of the synthetic tip.
    const input = "commit refs/heads/main\ncommitter Test Author <author@example.invalid> 1700000001 +0000\n" +
      "data 4\nnext\nfrom " + git("rev-parse","HEAD") + "\nM 040000 " + git("write-tree") + " \n\n";
    execFileSync("git",["fast-import","--quiet"],{cwd:repo,env,stdio:"pipe",input});
  };
  return {root,repo,write,git,run,advance};
}

function checkAndStop({run,repo}, unavailable, args=[]) {
  const result = run(["check","--json",...args]);
  assert.equal(result.status,0,result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status,"pass");
  assert.deepEqual(report.findings,[]);
  assert.deepEqual(report.coverage.unavailable,unavailable);
  const stop = run(["hook","claude-stop",...args],repo,"{}");
  assert.equal(stop.status,0,stop.stderr);
  assert.equal(stop.stdout,"");
  assert.equal(stop.stderr,""); // exclude the internal-error fail-open path
  return report;
}

test("Git ignores external drivers, filters, fsmonitor, inherited Git overrides and option-like refs", t=>{
  const {root,repo,write,git,run} = fixture(t);
  const marker = join(root,"marker"), command = "touch " + marker;
  write("app.ts","export const replacement = 3\n");
  write(".gitattributes","*.ts diff=demo filter=demo\n");
  for (const key of ["core.fsmonitor","diff.external","diff.demo.textconv","filter.demo.clean"]) git("config",key,command);
  const result = run(["check","--json"],repo,"",{
    GIT_EXTERNAL_DIFF:command,GIT_DIR:root,GIT_INDEX_FILE:marker,GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"core.fsmonitor",
    GIT_CONFIG_VALUE_0:command,GIT_DIFF_OPTS:"--stat",GIT_WORK_TREE:root,GIT_PAGER:command,GIT_SSH_COMMAND:command,
  });
  assert.equal(result.status,1,result.stderr);
  assert.ok(JSON.parse(result.stdout).findings.some(f=>f.rule==="DV001" && f.symbol==="current"));
  assert.throws(()=>checkRepo(repo,{base:"--output="+marker}));
  assert.equal(run(["check","--base=--output="+marker]).status,2);
  assert.equal(existsSync(marker),false);
});

test("Working tree includes untracked and staged changes, excludes ignored files and preserves index bytes",t=>{
  const {repo,git,write} = fixture(t);
  write("app.ts","// @ts-ignore\n");
  git("add","app.ts");
  write("app.ts","export const current = 3\n");
  write(".gitignore","ignore.ts\n");
  write("ignore.ts","it.skip('x')");
  write("untracked.ts","// eslint-disable-next-line\n");
  const index = join(repo,".git/index"), original = readFileSync(index);
  const result = checkRepo(repo,{allow:["app.ts"]});
  assert.equal(result.coverage.mode,"git");
  assert.deepEqual(result.findings.filter(f=>f.path==="untracked.ts").map(f=>f.rule),["DV005","DV007"]);
  assert.ok(!result.findings.some(f=>["app.ts","ignore.ts"].includes(f.path)));
  assert.deepEqual(checkRepo(repo,{staged:true}).findings.map(f=>f.rule),["DV001","DV005"]);
  assert.deepEqual(readFileSync(index),original);
});

test("Git NUL paths handle whitespace, quotes, newlines and leading hyphens, staged + unstaged", t=>{
  const {repo,write,git} = fixture(t);
  const names = ["a space.ts",'a"quote.ts',"-flag.ts","new\nline.ts"];
  for (const name of names) write(name,"test.skip('x')\n");
  for (const staged of [false,true]) {
    if (staged) git("add","--",...names);
    assert.deepEqual(checkRepo(repo,{staged}).findings.map(f=>f.path), [...names].sort());
  }
});

test("Git merge-base uses commit objects, staged renames and untracked moves preserve symbols", t=>{
  const {repo,git,write} = fixture(t);
  write("extra.ts","test.skip('x')");
  const base = git("rev-parse","HEAD^");
  const report = checkRepo(repo,{base,head:"HEAD"});
  assert.deepEqual(report.findings.map(f=>f.symbol),["old"]);
  renameSync(join(repo,"app.ts"),join(repo,"moved.ts"));
  assert.deepEqual(checkRepo(repo).findings.map(f=>f.path),["extra.ts"]);
  git("add","--","app.ts","moved.ts");
  assert.deepEqual(checkRepo(repo,{staged:true}).findings,[]);
  git("update-ref","refs/remotes/origin/main",base);
  git("symbolic-ref","refs/remotes/origin/HEAD","refs/remotes/origin/main");
  assert.ok(checkRepo(repo).findings.some(f=>f.symbol==="old"));
});

test("Git errors, shallow unrelated history, missing refs, unsupported Git and invalid switches exit 2", t=>{
  const {root,run,repo,git} = fixture(t);
  for (const args of [["--base","absent"],["--head","HEAD"],["--base","main","--head","HEAD","--staged"]]) {
    assert.equal(run(["check",...args]).status,2);
  }
  assert.equal(run(["check"],root).status,2);
  const clone = join(root,"shallow");
  git("clone","-q","--depth=1","file://" + repo,clone);
  const first = git("rev-parse","HEAD^");
  git("-C",clone,"fetch","-q","--depth=1","origin",first+":refs/heads/older");
  const result = run(["check","--base","older"],clone);
  assert.equal(result.status,2);
  assert.match(result.stderr,/merge-base/);
  for (const probe of ["echo 'git version 2.43.0'", "exit 129"]) {
    writeFileSync(join(root,"git"),"#!/bin/sh\n" + probe + "\n",{mode:0o755});
    const old = run(["check"],repo,"",{PATH:root});
    assert.equal(old.status,2);
    assert.match(old.stderr,/Git >=2\.44.*--no-lazy-fetch/);
  }
});

test("Git refuses config and parent symlinks but skips untracked leaf symlinks", t=>{
  const {repo,root,run,git} = fixture(t);
  const outside = join(root,"outside");
  writeFileSync(outside,"{}");
  symlinkSync(outside,join(repo,".diffveil.json"));
  assert.equal(run(["check"]).status,2);
  rmSync(join(repo,".diffveil.json"));
  writeFileSync(outside,"test.only('outside')");
  symlinkSync(outside,join(repo,"link.ts"));
  checkAndStop({repo,run},["symlink"]);
  assert.equal(run(["check","--require-full"]).status,2);
  rmSync(join(repo,"link.ts"));
  mkdirSync(join(repo,"src"));
  writeFileSync(join(repo,"src","x.ts"),"x");
  git("add","src/x.ts");
  renameSync(join(repo,"src"),join(root,"saved"));
  symlinkSync(join(root,"saved"),join(repo,"src"));
  assert.equal(run(["check"]).status,2);
});

test("Git skips unchanged tracked links and reports changed, added and deleted links without following them",t=>{
  const f = fixture(t);
  const {repo,git,write,advance} = f;
  write("AGENTS.md","Instructions\n");
  const link = join(repo,"CLAUDE.md");
  symlinkSync("AGENTS.md",link);
  git("add","AGENTS.md","CLAUDE.md");
  checkAndStop(f,["symlink"]);
  advance();
  assert.equal(checkAndStop(f,[]).summary.files,0);
  rmSync(link);
  assert.deepEqual(checkRepo(repo).coverage.unavailable,["symlink"]);
  symlinkSync("absent.md",link);
  checkAndStop(f,["symlink"]);
  git("add","CLAUDE.md");
  checkAndStop(f,["symlink"],["--staged"]);
  advance();
  checkAndStop(f,["symlink"],["--base","HEAD^","--head","HEAD"]);
});

test("Git skips nested repos and changed gitlinks, including a submodule checkout at a different revision",t=>{
  const f = fixture(t);
  const {repo,git,advance} = f;
  git("clone","-q","--no-local",repo,"sub");
  checkAndStop(f,["nested-repo"]);
  git("update-index","--add","--cacheinfo","160000",git("rev-parse","HEAD"),"sub");
  checkAndStop(f,["submodule"]);
  advance();
  checkAndStop(f,[]);
  git("-C","sub","checkout","-q","HEAD^");
  checkAndStop(f,["submodule"]);
  git("update-index","--cacheinfo","160000",git("-C","sub","rev-parse","HEAD"),"sub");
  checkAndStop(f,["submodule"],["--staged"]);
  advance();
  checkAndStop(f,["submodule"],["--base","HEAD^","--head","HEAD"]);
});

test("Git skips NUL and invalid UTF-8 in working, staged and ref pairs, including binary preimages",t=>{
  const f = fixture(t);
  const {repo,write,git,advance,run} = f;
  write("pic.png",Buffer.from([137,80,78,71,13,10,26,10]));
  git("add","pic.png");
  advance();
  checkAndStop(f,[]);
  write("pic.png",Buffer.from([137,80,78,71,13,10,26,10,1]));
  checkAndStop(f,["binary"]);
  write("settings.json","{\0");
  write("config.yaml",Buffer.from([0xc0,0x80]));
  git("add","pic.png","settings.json","config.yaml");
  checkAndStop(f,["binary"],["--staged"]);
  advance();
  checkAndStop(f,["binary"],["--base","HEAD^","--head","HEAD"]);
  write("settings.json","{}");
  rmSync(join(repo,"pic.png"));
  checkAndStop(f,["binary"]);
  assert.equal(run(["check","--require-full"]).status,2);
  assert.deepEqual(checkRepo(repo,{deny:["settings.json"]}).findings.map(f=>f.rule),["DV007"]);
  git("add","-u");
  advance();
  checkAndStop(f,["binary"],["--base","HEAD^","--head","HEAD"]);
});

test("Skipped files never mask a text failure or bypass the Stop gate",t=>{
  const {repo,write,run,git} = fixture(t);
  write("x.json","\0test.only()");
  symlinkSync("missing",join(repo,"link.ts"));
  git("init","-q","nested");
  write("app.ts","test.skip('must run')");
  const result = run(["check","--json"]);
  assert.equal(result.status,1,result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.coverage.unavailable,["binary","nested-repo","symlink"]);
  assert.deepEqual(report.findings.map(f=>f.rule),["DV001","DV005"]);
  const stop = run(["hook","claude-stop"],repo,"{}");
  assert.equal(stop.status,2,stop.stderr);
  assert.match(stop.stderr,/DV005/);
});

test("Working scan opens only candidates, preserves the index and compares reverted staged edits to base",t=>{
  const {repo,write,git,advance,root} = fixture(t);
  const clean = Array.from({length:40},(_,i)=>"clean-"+i+".ts");
  for (const name of clean) write(name,"export const sample = 1\n");
  write(".gitattributes","*.ts filter=sample\n");
  git("add",".gitattributes",...clean);
  advance();
  write("app.ts","test.only('staged')");
  git("add","app.ts");
  write("app.ts","export const current = 2\n");
  const marker = join(root,"marker");
  git("config","filter.sample.clean","touch " + marker);
  write(clean[0],"export const edited = 1\n"); // same size
  write("new.ts","export const newFile = 1\n");
  const index = join(repo,".git/index"), original = readFileSync(index);
  const open = t.mock.method(fs,"openSync");
  syncBuiltinESMExports();
  try {
    const report = checkRepo(repo);
    assert.equal(report.summary.files,2);
    assert.deepEqual(report.findings.map(f=>f.symbol),["sample"]);
    const opened = open.mock.calls.map(c=>c.arguments[0].split("/").at(-1));
    assert.deepEqual(opened.sort(),["app.ts",clean[0],"new.ts"]);
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(readFileSync(index),original);
  assert.equal(existsSync(marker),false);
});

test("config acceptance requires exact rule/path/symbol and a reason, supports explicit override", t=>{
  const {write,run} = fixture(t);
  write("app.ts","");
  const a = {rule:"DV001",path:"app.ts",symbol:"current",reason:"Retired by product"};
  write(".diffveil.json",JSON.stringify({accept:[a]}));
  const result = run(["check","--json"]);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).summary.error,0);
  write("other.json",JSON.stringify({accept:[{...a,symbol:"other"}]}));
  assert.equal(run(["check","--config","other.json"]).status,1);
  for (const reason of [undefined,"","   ",4]) {
    write(".diffveil.json",JSON.stringify({accept:[{...a,reason}]}));
    assert.equal(run(["check"]).status,2);
  }
  for(const invalid of ["{", '{"allow":false}', '{"failOn":"warn","failOn":"info"}']) {
    write(".diffveil.json",invalid);
    assert.equal(run(["check"]).status,2);
  }
});

test("Claude Stop blocks first violation, never loops and warns on internal error",t=>{
  const {root,repo,write,run} = fixture(t);
  write("app.ts","it.only('x')");
  const stop = (active,cwd=repo) => run(["hook","claude-stop","--base","main"],root,JSON.stringify({stop_hook_active:active,cwd}));
  for (const active of [false,undefined,true]) {
    const result = stop(active);
    assert.equal(result.status,active?0:2,result.stderr);
    assert.match(result.stderr,active?/warning.*Stop/:/DV005/);
    assert.equal(result.stdout,"");
  }
  const error = stop(false,root);
  assert.equal(error.status,0);
  assert.match(error.stderr,/warning/);
});

test("Claude Stop warns on an active loop guard even with no findings",t=>{
  const {repo,run} = fixture(t);
  const stop = run(["hook","claude-stop"],repo,'{"stop_hook_active":true}');
  assert.equal(stop.status,0);
  assert.equal(stop.stdout,"");
  assert.match(stop.stderr,/warning.*loop guard.*allowing Stop/);
});

test("Claude Stop lists errors and warnings before truncating informational findings", t=>{
  const {repo,write,run} = fixture(t);
  write("app.ts","// TODO FIXME XXX\nconsole.log(1)\ndebugger");
  write("z.yaml","key: 1\nkey: 2");
  const result = run(["hook","claude-stop","--base","main","--fail-on","warn"],repo,"{}");
  assert.equal(result.status,2);
  assert.match(result.stderr,/DV001.*DV010.*DV006/s);
});

test("Git worktree discovery handles nested paths and rejects a redirected root",t=>{
  const {repo,root,git,write} = fixture(t);
  mkdirSync(join(repo,"src"));
  write("src/new.js","test.only('x')");
  assert.equal(checkRepo(join(repo,"src")).summary.error,1);
  git("config","core.worktree",root);
  assert.throws(()=>checkRepo(repo),/worktree root/);
});
