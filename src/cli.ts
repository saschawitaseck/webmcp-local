/**
 * Command-line interface for webmcp-local.
 */

import { readFileSync } from "node:fs";
import { extractLocalTruth, validateLocalTruth } from "./jsonld.js";
import { generateLlmsTxt, validateLlmsTxt } from "./llms.js";
import { createWebMcpTools } from "./tools.js";
import type { Diagnostic } from "./types.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readFile?: (path: string) => string;
}

const VERSION = "0.1.0";

export const HELP = `webmcp-local ${VERSION}

Open discovery and booking-hold helpers for local business websites.

Usage:
  webmcp-local validate <html-file> [--json] [--min-score <n>]
  webmcp-local llms-txt <html-file> [--base-url <url>] [--business <n>] [--check]
  webmcp-local tools <html-file> [--business <n>]
  webmcp-local extract <html-file>

Commands:
  validate   Check the schema.org JSON-LD on a page and print pass/fail diagnostics.
  llms-txt   Generate a ready-to-host /llms.txt from the page's JSON-LD.
  tools      Print the W3C WebMCP tool manifest for the business.
  extract    Print the normalized local-business facts as JSON.

Options:
  --json            Print machine-readable JSON.
  --min-score <n>   Fail validation when the readiness score is below n.
  --business <n>    Pick the n-th business on the page, starting at 0 (default 0).
  --base-url <url>  Base URL for the generated llms.txt.
  --check           Validate the generated llms.txt and report problems on stderr.
  -h, --help        Show this help.
  -v, --version     Show the version.

Exit codes:
  0  success
  1  validation failed
  2  usage error or unreadable file
`;

interface Args {
  command?: string;
  file?: string;
  json: boolean;
  check: boolean;
  help: boolean;
  version: boolean;
  minScore?: number;
  business: number;
  baseUrl?: string;
  error?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { json: false, check: false, help: false, version: false, business: 0 };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "-v" || a === "--version") args.version = true;
    else if (a === "--json") args.json = true;
    else if (a === "--check") args.check = true;
    else if (a === "--min-score" || a === "--business" || a === "--base-url") {
      const v = argv[++i];
      if (v === undefined) {
        args.error = `${a} needs a value.`;
        break;
      }
      if (a === "--base-url") args.baseUrl = v;
      else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0) {
          args.error = `${a} must be a non-negative integer.`;
          break;
        }
        if (a === "--min-score") args.minScore = n;
        else args.business = n;
      }
    } else if (a.startsWith("-") && a !== "-") {
      args.error = `Unknown option ${a}.`;
      break;
    } else positional.push(a);
  }
  args.command = positional[0];
  args.file = positional[1];
  if (positional.length > 2) args.error ??= "Too many arguments.";
  return args;
}

function formatDiagnostic(d: Diagnostic): string {
  const where = d.path ? ` (${d.path})` : "";
  const fix = d.fix ? `\n      fix: ${d.fix}` : "";
  return `  - [${d.code}] ${d.message}${where}${fix}`;
}

function readInput(file: string, io: CliIo): string {
  if (io.readFile) return io.readFile(file);
  if (file === "-") return readFileSync(0, "utf8");
  return readFileSync(file, "utf8");
}

/** Runs the CLI and returns the exit code. */
export function runCli(argv: string[], io: CliIo): number {
  const args = parseArgs(argv);
  if (args.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (args.help || (!args.command && !args.error)) {
    io.stdout(HELP);
    return args.help || !args.error ? 0 : 2;
  }
  if (args.error) {
    io.stderr(`Error: ${args.error}\n\n${HELP}`);
    return 2;
  }
  const commands = ["validate", "llms-txt", "tools", "extract"];
  if (!commands.includes(args.command!)) {
    io.stderr(`Error: unknown command "${args.command}".\n\n${HELP}`);
    return 2;
  }
  if (!args.file) {
    io.stderr(`Error: ${args.command} needs an HTML file (or - for stdin).\n`);
    return 2;
  }
  let html: string;
  try {
    html = readInput(args.file, io);
  } catch (err) {
    io.stderr(`Error: cannot read ${args.file}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  if (args.command === "validate") {
    const report = validateLocalTruth(html);
    const belowMin = args.minScore !== undefined && report.score < args.minScore;
    const pass = report.ok && !belowMin;
    if (args.json) {
      io.stdout(JSON.stringify({ ...report, pass, ...(args.minScore !== undefined ? { minScore: args.minScore } : {}) }, null, 2) + "\n");
      return pass ? 0 : 1;
    }
    const lines: string[] = [];
    lines.push(`${pass ? "PASS" : "FAIL"}  ${args.file}`);
    lines.push(`Score: ${report.score}/100   Businesses: ${report.businesses.length}   JSON-LD blocks: ${report.blocks.length}`);
    for (const r of report.results) {
      lines.push(`  #${r.index} ${r.name ?? "(unnamed)"} [${r.types.join(", ") || "no type"}] score ${r.score}/100 ${r.ok ? "ok" : "has errors"}`);
    }
    if (report.errors.length) {
      lines.push("", `Errors (${report.errors.length}):`, ...report.errors.map(formatDiagnostic));
    }
    if (report.warnings.length) {
      lines.push("", `Warnings (${report.warnings.length}):`, ...report.warnings.map(formatDiagnostic));
    }
    if (report.info.length) {
      lines.push("", `Notes (${report.info.length}):`, ...report.info.map(formatDiagnostic));
    }
    if (belowMin) lines.push("", `Score ${report.score} is below --min-score ${args.minScore}.`);
    io.stdout(lines.join("\n") + "\n");
    return pass ? 0 : 1;
  }

  const extraction = extractLocalTruth(html);
  const business = extraction.businesses[args.business];
  if (!business) {
    if (args.json) {
      io.stdout(JSON.stringify({ ok: false, diagnostics: extraction.diagnostics }, null, 2) + "\n");
    }
    const why = extraction.businesses.length
      ? `the page has ${extraction.businesses.length} business(es), so --business ${args.business} is out of range`
      : extraction.diagnostics.map((d) => d.message).join(" ") || "no local business found";
    io.stderr(`Error: ${why}.\n`);
    return 1;
  }

  if (args.command === "extract") {
    io.stdout(JSON.stringify(args.json ? extraction : business, null, 2) + "\n");
    return 0;
  }

  if (args.command === "tools") {
    const manifest = {
      schemaVersion: "webmcp-local/tools/0.1",
      business: { name: business.name ?? null, types: business.types, ...(business.url ? { url: business.url } : {}) },
      tools: createWebMcpTools(business),
    };
    io.stdout(JSON.stringify(manifest, null, 2) + "\n");
    return 0;
  }

  // llms-txt
  const text = generateLlmsTxt(business, args.baseUrl ? { baseUrl: args.baseUrl } : {});
  io.stdout(text);
  if (args.check) {
    const v = validateLlmsTxt(text);
    for (const d of [...v.errors, ...v.warnings]) io.stderr(`${d.level}: [${d.code}] ${d.message}\n`);
    return v.ok ? 0 : 1;
  }
  return 0;
}
