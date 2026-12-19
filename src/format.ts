import { RULES, VERSION, type Report } from "./types.js";

export function printable(text: string) {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ch =>
    "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}
export function formatText(report: Report): string {
  const { summary: s, coverage: c } = report;
  const rows = ["diffveil " + report.status.toUpperCase() + " (" + c.mode + ") · " +
    s.files + " files · " + s.error + " error · " + s.warn + " warn · " + s.info + " info"];
  if (c.unavailable.length) rows.push("Unavailable: " + c.unavailable.join(", "));
  for (const f of report.findings) {
    rows.push(printable(f.path + ":" + f.line + " " + f.severity + " " + f.rule + " " + f.message));
    if (f.snippet) rows.push("  " + printable(f.snippet));
  }
  return rows.join("\n");
}

export function formatSarif(report: Report) {
  const levels = { info: "note", warn: "warning", error: "error" };
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: { driver: {
        name: "diffveil", version: VERSION,
        rules: Object.entries(RULES).map(([id, text]) => ({ id, shortDescription: { text } })),
      } },
      properties: { coverage: report.coverage },
      results: report.findings.map(f => ({
        ruleId: f.rule, level: levels[f.severity], message: { text: f.message },
        locations: [{ physicalLocation: {
          artifactLocation: { uri: f.path.split("/").map(encodeURIComponent).join("/") },
          region: { startLine: f.line, ...(f.snippet ? { snippet: { text: f.snippet } } : {}) },
        } }],
      })),
    }],
  };
}
