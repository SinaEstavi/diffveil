import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";

const frame = (id,method,params={}) => JSON.stringify({jsonrpc:"2.0",id,method,params}) + "\r\n";
const init = frame(1,"initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"tests",version:"1"}});
const call = (id, args, name="diffveil_check_patch") => frame(id,"tools/call",{name,arguments:args});
const patch = "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-export const old = 1\n+test.skip('🌿')\n";

async function exchange(...chunks) {
  // The permission model denies spawning children and reading anything outside dist.
  const child = spawn(process.execPath,["--permission","--allow-fs-read=./dist","dist/cli.js","--mcp"],{
    env:{PATH:"",LANG:"C"},timeout:15000,
  });
  const closed = once(child,"close");
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data",s=>stdout+=s);
  child.stderr.setEncoding("utf8").on("data",s=>stderr+=s);
  for (const chunk of chunks) {
    if (!child.stdin.write(chunk)) await once(child.stdin,"drain");
    if (chunks.length>1) await new Promise(done=>setTimeout(done,25));
  }
  child.stdin.end();
  assert.equal((await closed)[0],0,stderr);
  assert.ok(stdout.endsWith("\n"));
  return stdout.trimEnd().split("\n").map(line=>JSON.parse(line));
}

test("MCP protocol-only source, handshake, split UTF-8, notifications, policy failures and no host capabilities", async()=>{
  assert.doesNotMatch(readFileSync("src/mcp.ts","utf8"),/console\.log|node:(?:child_process|fs)|checkRepo/);
  const data = Buffer.from(init + frame(undefined,"notifications/initialized") + frame(2,"ping") + frame(3,"tools/list") +
    call(4,{patch}) + call(5,{files:[{beforePath:null,afterPath:"cfg.json",before:null,after:"{}"}]},"diffveil_check_snapshots"));
  const split = data.indexOf(Buffer.from("🌿")) + 2;
  const replies = await exchange(data.subarray(0,split), data.subarray(split));
  assert.deepEqual(replies.map(r=>r.id), [1,2,3,4,5]);
  assert.ok(replies.every(r=>r.jsonrpc==="2.0"));
  assert.equal(replies[0].result.protocolVersion,"2025-11-25");
  assert.deepEqual(replies[1].result,{});
  const tools = replies[2].result.tools;
  assert.equal(tools.length,2);
  for (const tool of tools) {
    assert.deepEqual(tool.annotations,{readOnlyHint:true,destructiveHint:false,openWorldHint:false});
    assert.equal(tool.inputSchema.additionalProperties,false);
  }
  assert.equal(replies[3].result.isError,false);
  assert.equal(replies[3].result.structuredContent.status,"fail");
  assert.match(replies[3].result.content[0].text,/🌿/);
  assert.equal(JSON.parse(replies[4].result.content[0].text).status,"pass");
});

test("MCP ignores empty and whitespace-only frames without swallowing malformed JSON",async()=>{
  const replies = await exchange("\n\r\n \t", "\r\n"+init+"\n  \n{\n"+frame(2,"ping")+" \t");
  assert.deepEqual(replies.map(r=>r.id),[1,null,2]);
  assert.equal(replies[1].error.code,-32700);
  assert.deepEqual(replies[2].result,{});
});

test("MCP bad JSON, batch, pre-init, unknown method and closed schemas",async()=>{
  const out = await exchange("{\n[]\n"+frame(0,"tools/list")+init+frame(2,"nope")+
    call(3,{patch,root:"."})+call(4,{patch,allow:1})+call(5,{patch:2})+call(6,{patch},"check_repo")+
    call(7,{files:[{beforePath:null,afterPath:"/tmp/a",before:null,after:"a"}]},"diffveil_check_snapshots")+
    call(8,{patch,requireFull:true})+call(9,{patch:"invalid"})+call(10,{patch,noSnippets:true}));
  assert.deepEqual(out.slice(0,10).map(r=>r.error?.code),[-32700,-32600,-32600,undefined,-32601,-32602,-32602,-32602,-32602,-32602]);
  assert.ok(out[10].result.isError && out[11].result.isError);
  assert.doesNotMatch(out[12].result.content[0].text,/snippet/);
});

test("MCP rejects oversized frame then resumes at next delimiter",async()=>{
  const res = await exchange(init,Buffer.alloc(8*1024*1024+128,32),"\n"+frame(2,"ping"));
  assert.equal(res.length,3);
  assert.equal(res[1].error.code,-32600);
  assert.match(res[1].error.message,/8 MiB/);
  assert.deepEqual(res[2].result,{});
});
