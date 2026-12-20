import { once } from "node:events";
import { checkPatch, checkSnapshots } from "./check.js";
import { ensure, fields, record, validateFiles, VERSION } from "./types.js";
import { validateOptions } from "./options.js";

const maxFrame = 8 * 1024 * 1024;
const serverInfo = { name: "diffveil", version: VERSION };
const protocolVersion = "2025-11-25";
const globs = { type: "array", items: { type: "string" }, maxItems: 256 };
const common = {
  allow: globs, deny: globs, failOn: { type: "string", enum: ["error", "warn", "info"] },
  noSnippets: { type: "boolean" },
};
const nullable = { type: ["string", "null"] };
const pair = {
  type: "object", additionalProperties: false,
  required: ["beforePath", "afterPath", "before", "after"],
  properties: { beforePath: nullable, afterPath: nullable, before: nullable, after: nullable },
};
const tool = (name: string, description: string, required: string, properties: Record<string, unknown>) => ({
  name, description,
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: { type: "object", additionalProperties: false, required: [required], properties: { ...common, ...properties } },
});
const tools = [
  tool("diffveil_check_patch", "Check supplied unified diff text with explicit coverage limits.", "patch", {
    patch: { type: "string" }, requireFull: { type: "boolean" },
  }),
  tool("diffveil_check_snapshots", "Check supplied before/after text pairs. Paths are labels only.", "files", {
    files: { type: "array", items: pair, maxItems: 20000 },
    maxDeleteRatio: { type: "number", minimum: 0, maximum: 1 },
    minLines: { type: "integer", minimum: 1 },
  }),
];

function call(params: Record<string, unknown>) {
  fields(params, ["name", "arguments", "_meta"]);
  const spec = tools.find(t => t.name === params.name);
  ensure(spec, "Unknown tool");
  const args = params.arguments;
  fields(args, Object.keys(spec.inputSchema.properties));
  const { patch, files, ...options } = args;
  validateOptions(options);
  let check;
  if (spec.name === "diffveil_check_patch") {
    ensure(typeof patch === "string", "Expected patch text");
    check = () => checkPatch(patch, options);
  } else {
    validateFiles(files);
    check = () => checkSnapshots(files, options);
  }
  try {
    const report = check();
    const text = JSON.stringify(report);
    ensure(Buffer.byteLength(text) <= maxFrame, "Report too large");
    return { content: [{ type: "text", text }], structuredContent: report, isError: false };
  } catch (e) {
    return { content: [{ type: "text", text: e instanceof Error ? e.message : "Check failed" }], isError: true };
  }
}

function error(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
function session() {
  let initialized = false;
  return (bytes: Buffer) => {
    let request: unknown;
    try {
      const line = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!line.trim()) return;
      request = JSON.parse(line);
    }
    catch { return error(null, -32700, "Parse error"); }
    if (!record(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string" ||
      ("id" in request && typeof request.id !== "string" && !Number.isSafeInteger(request.id))) {
      return error(null, -32600, "Invalid request");
    }
    const { id, method, params = {} } = request;
    if (id === undefined) return;
    if (!initialized && method !== "initialize" && method !== "ping") return error(id, -32600, "Initialize first");
    if (!record(params) || ("_meta" in params && !record(params._meta))) return error(id, -32602, "Invalid params");
    const success = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    try {
      switch (method) {
        case "initialize":
          if (initialized) return error(id, -32600, "Already initialized");
          fields(params, ["protocolVersion", "capabilities", "clientInfo", "_meta"]);
          ensure(!("protocolVersion" in params) || typeof params.protocolVersion === "string", "Invalid protocol");
          for (const k of ["capabilities", "clientInfo"]) if (k in params) ensure(record(params[k]), "Invalid client");
          initialized = true;
          return success({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo });
        case "ping":
          fields(params, ["_meta"]);
          return success({});
        case "tools/list":
          fields(params, ["_meta", "cursor"]);
          ensure(!("cursor" in params) || typeof params.cursor === "string", "Invalid cursor");
          return success({ tools });
        case "tools/call":
          return success(call(params));
        default:
          return error(id, -32601, "Method not found");
      }
    } catch { return error(id, -32602, "Invalid params"); }
  };
}

export async function serve() {
  const handle = session();
  const buffer = Buffer.allocUnsafe(maxFrame);
  let length = 0, discard = false;
  async function finish() {
    const frame = discard ? undefined : handle(buffer.subarray(0, length));
    length = 0;
    discard = false;
    if (frame && !process.stdout.write(JSON.stringify(frame) + "\n")) await once(process.stdout, "drain");
  }
  for await (const chunk of process.stdin) {
    const bytes = chunk as Buffer;
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline === -1 ? bytes.length : newline;
      if (!discard && length + end - start > maxFrame) {
        discard = true;
        const reply = error(null, -32600, "Frame exceeds 8 MiB");
        if (!process.stdout.write(JSON.stringify(reply) + "\n")) await once(process.stdout, "drain");
      }
      if (!discard) length += bytes.copy(buffer, length, start, end);
      if (newline === -1) break;
      await finish();
      start = newline + 1;
    }
  }
  if (length || discard) await finish();
}
