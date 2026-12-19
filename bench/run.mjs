import { checkPatch } from "../dist/index.js";
import { performance } from "node:perf_hooks";
import { strict as assert } from "node:assert";

const changes = Array.from({length:500},(_,i) =>
  "-const item" + i + " = catalog[" + i + "];\n+const item" + i + " = products[" + i + "];");
const patch = "--- a/catalog.ts\n+++ b/catalog.ts\n@@ -1,500 +1,500 @@\n" + changes.join("\n") + "\n";
for (let i=0;i<10;i++) assert.equal(checkPatch(patch).status,"pass");
const times = [];
for (let i=0;i<100;i++) {
  const start = performance.now();
  const result = checkPatch(patch);
  times.push(performance.now()-start);
  assert.equal(result.coverage.mode,"patch");
}
times.sort((a,b)=>a-b);
process.stdout.write("Pure patch · 1,000 changed lines (500 removed + 500 added) · 10 warmups · 100 samples · " +
  process.version + " " + process.platform + "/" + process.arch + "\n" +
  "median " + ((times[49]+times[50])/2).toFixed(3) + " ms · p95 " + times[94].toFixed(3) +
  " ms\nGit mode is dominated by git subprocess cost and is outside this measurement.\n");
