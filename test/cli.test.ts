import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateLlmsTxt } from "../src/index.js";

const bin = fileURLToPath(new URL("../bin/webmcp-local.js", import.meta.url));
const cedar = fileURLToPath(new URL("../examples/cedar-creek-barn.html", import.meta.url));
const harbor = fileURLToPath(new URL("../examples/harborview-conservatory.html", import.meta.url));

function run(...args: string[]) {
  const r = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("CLI", () => {
  it("prints help and version", () => {
    expect(run("--help").out).toContain("webmcp-local validate");
    expect(run("--help").code).toBe(0);
    expect(run("--version").out.trim()).toBe("0.1.0");
    expect(run().code).toBe(0);
  });

  it("validates a good page with exit code 0", () => {
    const r = run("validate", cedar);
    expect(r.code).toBe(0);
    expect(r.out).toContain("PASS");
    expect(r.out).toContain("Cedar Creek Barn");
  });

  it("fails a page with malformed JSON-LD with exit code 1", () => {
    const r = run("validate", harbor);
    expect(r.code).toBe(1);
    expect(r.out).toContain("FAIL");
    expect(r.out).toContain("jsonld_parse_error");
    expect(r.out).toContain("fix:");
  });

  it("prints JSON and honours --min-score", () => {
    const r = run("validate", cedar, "--json");
    const parsed = JSON.parse(r.out);
    expect(parsed.ok).toBe(true);
    expect(parsed.pass).toBe(true);
    expect(run("validate", cedar, "--min-score", "101").code).toBe(1);
  });

  it("fails a page without JSON-LD", () => {
    const dir = mkdtempSync(join(tmpdir(), "webmcp-local-"));
    const file = join(dir, "empty.html");
    writeFileSync(file, "<html><body>Nothing here</body></html>");
    const r = run("validate", file);
    expect(r.code).toBe(1);
    expect(r.out).toContain("jsonld_missing");
  });

  it("generates llms.txt that passes validation", () => {
    const r = run("llms-txt", cedar, "--check");
    expect(r.code).toBe(0);
    expect(r.out.startsWith("# Cedar Creek Barn")).toBe(true);
    expect(validateLlmsTxt(r.out).ok).toBe(true);
    expect(r.err).toBe("");
  });

  it("prints the WebMCP tool manifest", () => {
    const r = run("tools", cedar);
    expect(r.code).toBe(0);
    const manifest = JSON.parse(r.out);
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual([
      "get_business_info",
      "check_availability",
      "request_booking_hold",
      "get_hold_status",
    ]);
    expect(manifest.tools[0].annotations.readOnlyHint).toBe(true);
  });

  it("selects a business by index and extracts facts", () => {
    const r = run("extract", harbor, "--business", "1");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).name).toBe("Quayside Kitchen");
    expect(run("tools", harbor, "--business", "5").code).toBe(1);
  });

  it("reports usage errors with exit code 2", () => {
    expect(run("validate").code).toBe(2);
    expect(run("frobnicate", cedar).code).toBe(2);
    expect(run("validate", "/nonexistent/page.html").code).toBe(2);
    expect(run("validate", cedar, "--bogus").code).toBe(2);
  });
});
