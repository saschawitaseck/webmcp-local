/**
 * /llms.txt generation and validation for local-business websites.
 * Follows the llms.txt proposal: an H1 title, an optional summary blockquote,
 * optional details, then H2 sections with markdown link lists.
 */

import { formatAddress } from "./jsonld.js";
import type { Diagnostic, LocalBusinessTruth } from "./types.js";

export interface GenerateLlmsTxtOptions {
  /** Site root used for the "Base URL:" line and to resolve relative endpoints. */
  baseUrl?: string;
  /** Extra links for the Optional section. */
  links?: { title: string; url: string; notes?: string }[];
  /** Include the "## Optional" section. Default true. */
  includeOptional?: boolean;
}

function absolute(url: string | undefined, base: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return base ? new URL(url, base).toString() : new URL(url).toString();
  } catch {
    return url;
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function place(b: LocalBusinessTruth): string | undefined {
  const a = b.address;
  if (!a) return undefined;
  const parts = [a.addressLocality, a.addressRegion ?? a.addressCountry].filter(Boolean);
  return parts.length ? parts.join(", ") : undefined;
}

function priceLine(b: LocalBusinessTruth): string | undefined {
  const parts: string[] = [];
  if (b.priceRange) parts.push(b.priceRange);
  for (const o of b.offers) {
    const cur = o.priceCurrency ? ` ${o.priceCurrency}` : "";
    const unit = o.unitText ? ` per ${o.unitText}` : "";
    let amount: string | undefined;
    if (o.price !== undefined) amount = `${o.price}${cur}`;
    else if (o.minPrice !== undefined || o.maxPrice !== undefined) {
      amount = `${o.minPrice ?? "?"}-${o.maxPrice ?? "?"}${cur}`;
    }
    if (amount) parts.push(`${o.name ? `${o.name}: ` : ""}${amount}${unit}`);
  }
  if (!parts.length && b.currenciesAccepted?.length) parts.push(`currency ${b.currenciesAccepted.join(", ")}`);
  return parts.length ? parts.join("; ") : undefined;
}

function hoursLines(b: LocalBusinessTruth): string[] {
  const out = [...b.openingHoursText];
  for (const s of b.openingHours) {
    const days = s.days.length ? s.days.join(", ") : "All days";
    const time = s.opens && s.closes ? ` ${s.opens}-${s.closes}` : s.opens ? ` from ${s.opens}` : "";
    const season = s.validFrom || s.validThrough ? ` (${s.validFrom ?? "..."} to ${s.validThrough ?? "..."})` : "";
    out.push(`${days}${time}${season}`);
  }
  return out;
}

/** Generates a /llms.txt file for one business. */
export function generateLlmsTxt(truth: LocalBusinessTruth, options: GenerateLlmsTxtOptions = {}): string {
  const base = options.baseUrl ?? truth.url;
  const name = truth.name ?? "Local business";
  const lines: string[] = [];
  lines.push(`# ${oneLine(name)}`, "");

  const kind = truth.types.find((t) => t !== "LocalBusiness") ?? truth.types[0] ?? "Local business";
  const where = place(truth);
  const summaryBits = [`${kind.replace(/([a-z])([A-Z])/g, "$1 $2")}${where ? ` in ${where}` : ""}.`];
  if (truth.description) summaryBits.push(oneLine(truth.description));
  summaryBits.push("Booking requests are holds until the owner approves them.");
  lines.push(`> ${summaryBits.join(" ")}`, "");

  if (base) {
    const b = absolute(base, undefined);
    if (b && /^https?:\/\//.test(b)) lines.push(`Base URL: ${b.endsWith("/") ? b : `${b}/`}`, "");
  }

  const currency = truth.currenciesAccepted?.join(", ") ?? truth.offers.find((o) => o.priceCurrency)?.priceCurrency;
  const facts: [string, string | undefined][] = [
    ["Name", truth.name],
    ["Type", truth.types.join(", ") || undefined],
    ["Address", formatAddress(truth)],
    ["Time zone", truth.timezone],
    ["Capacity", truth.capacity !== undefined ? `${truth.capacity} guests` : undefined],
    ["Pricing", priceLine(truth)],
    ["Currency", currency],
    ["Phone", truth.telephone],
    ["Email", truth.email],
    ["Website", absolute(truth.url, base)],
  ];
  for (const [k, v] of facts) if (v) lines.push(`- ${k}: ${oneLine(v)}`);
  const hours = hoursLines(truth);
  if (hours.length) lines.push(`- Opening hours: ${hours.map(oneLine).join("; ")}`);
  lines.push("");

  lines.push("## Booking", "");
  lines.push("A hold reserves a date for a limited time. It becomes a booking only after the owner approves it, and it expires if nobody acts.", "");
  const booking = absolute(truth.endpoints.booking, base);
  const availability = absolute(truth.endpoints.availability, base);
  const status = absolute(truth.endpoints.holdStatus, base);
  if (availability) lines.push(`- [Check availability](${availability}): Read-only availability for a date.`);
  if (booking) lines.push(`- [Request a booking hold](${booking}): Ask for a hold; the owner approves or declines it.`);
  if (status) lines.push(`- [Hold status](${status}): Current state of a hold.`);
  if (!booking && !availability && !status) {
    const contact = truth.email ?? truth.telephone ?? absolute(truth.url, base);
    lines.push(`- No online booking endpoint is published.${contact ? ` Contact: ${contact}` : ""}`);
  }
  lines.push("- Hold states: held, pending_owner_approval, approved, declined, expired, cancelled.");
  lines.push("");

  lines.push("## WebMCP tools", "");
  lines.push("Pages that support WebMCP can register these tools for agents in the browser:", "");
  lines.push("- get_business_info: Published facts about the business (read-only).");
  lines.push("- check_availability: Availability for a date and party size (read-only).");
  lines.push("- request_booking_hold: Request a hold that waits for owner approval.");
  lines.push("- get_hold_status: Current state of a hold (read-only).");
  lines.push("");

  if (truth.policies.length) {
    lines.push("## Policies", "");
    for (const p of truth.policies) lines.push(`- ${oneLine(p.name)}: ${oneLine(p.value)}`);
    lines.push("");
  }

  if (options.includeOptional !== false) {
    const optional: string[] = [];
    for (const l of options.links ?? []) optional.push(`- [${oneLine(l.title)}](${l.url})${l.notes ? `: ${oneLine(l.notes)}` : ""}`);
    for (const s of truth.sameAs) optional.push(`- [Profile](${s})`);
    if (optional.length) lines.push("## Optional", "", ...optional, "");
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

export interface LlmsTxtLink {
  title: string;
  url: string;
  notes?: string;
  line: number;
}

export interface LlmsTxtSection {
  heading: string;
  line: number;
  links: LlmsTxtLink[];
  items: string[];
}

export interface ParsedLlmsTxt {
  title?: string;
  summary?: string;
  baseUrl?: string;
  details: string[];
  sections: LlmsTxtSection[];
}

export interface LlmsTxtValidation {
  ok: boolean;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  parsed: ParsedLlmsTxt;
}

const LINK_ITEM = /^\s*[-*+]\s+\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)\s*(?::\s*(.*))?$/;
const LIST_ITEM = /^\s*[-*+]\s+(.*)$/;

/** Parses an /llms.txt file into its title, summary, and sections. */
export function parseLlmsTxt(text: string): { parsed: ParsedLlmsTxt; problems: Diagnostic[] } {
  const problems: Diagnostic[] = [];
  const parsed: ParsedLlmsTxt = { details: [], sections: [] };
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  let current: LlmsTxtSection | undefined;
  let seenTitle = false;
  let inFence = false;

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence || !line.trim()) return;

    const h1 = /^#\s+(.*)$/.exec(line);
    if (h1 && !line.startsWith("##")) {
      if (seenTitle) {
        problems.push({ level: "error", code: "multiple_h1", message: `Line ${lineNo}: a second H1 heading. Only one title is allowed.`, path: `line ${lineNo}`, fix: "Use ## for sections." });
      } else if (current) {
        problems.push({ level: "error", code: "h1_after_section", message: `Line ${lineNo}: the H1 title comes after a section.`, path: `line ${lineNo}` });
      }
      seenTitle = true;
      parsed.title ??= h1[1]!.trim();
      return;
    }
    if (!seenTitle) {
      problems.push({ level: "error", code: "content_before_h1", message: `Line ${lineNo}: content appears before the H1 title.`, path: `line ${lineNo}`, fix: "Start the file with '# <name>'." });
      seenTitle = true;
    }
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2 && !line.startsWith("###")) {
      current = { heading: h2[1]!.trim(), line: lineNo, links: [], items: [] };
      parsed.sections.push(current);
      return;
    }
    if (/^###\s+/.test(line)) return;

    const link = LINK_ITEM.exec(line);
    const item = LIST_ITEM.exec(line);
    if (current) {
      if (link) {
        const entry: LlmsTxtLink = { title: link[1]!.trim(), url: link[2]!.trim(), line: lineNo };
        if (link[3]) entry.notes = link[3].trim();
        current.links.push(entry);
      } else if (item) {
        current.items.push(item[1]!.trim());
        if (/\]\(/.test(item[1]!)) {
          problems.push({ level: "error", code: "malformed_link", message: `Line ${lineNo}: list item looks like a link but is not a valid markdown link.`, path: `line ${lineNo}`, fix: "Use '- [Title](https://example.com/page): notes'." });
        }
      }
      return;
    }
    if (/^>/.test(line)) {
      const q = line.replace(/^>\s?/, "").trim();
      parsed.summary = parsed.summary ? `${parsed.summary} ${q}` : q;
      return;
    }
    const baseMatch = /^Base URL:\s*(.*?)\s*$/i.exec(line);
    if (baseMatch) {
      parsed.baseUrl = baseMatch[1];
      return;
    }
    if (item) parsed.details.push(item[1]!.trim());
    else parsed.details.push(line.trim());
  });

  if (!parsed.title) {
    problems.push({ level: "error", code: "missing_h1", message: "The file has no H1 title.", fix: "Start the file with '# <business name>'." });
  } else if (!parsed.title.trim()) {
    problems.push({ level: "error", code: "empty_h1", message: "The H1 title is empty." });
  }
  return { parsed, problems };
}

function linkProblem(url: string): string | undefined {
  if (!url) return "empty URL";
  if (/\s/.test(url)) return "URL contains spaces";
  if (/^(https?:)?\/\//i.test(url)) {
    try {
      new URL(url.startsWith("//") ? `https:${url}` : url);
      return undefined;
    } catch {
      return "invalid absolute URL";
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return /^(mailto|tel):/i.test(url) ? undefined : "unsupported URL scheme";
  }
  try {
    new URL(url, "https://relative.invalid/");
    return undefined;
  } catch {
    return "invalid relative URL";
  }
}

/** Validates an /llms.txt file for structure, broken links, and missing booking metadata. */
export function validateLlmsTxt(text: string): LlmsTxtValidation {
  const { parsed, problems } = parseLlmsTxt(typeof text === "string" ? text : "");
  const errors = problems.filter((p) => p.level === "error");
  const warnings = problems.filter((p) => p.level === "warning");

  if (!parsed.summary) {
    warnings.push({ level: "warning", code: "missing_summary", message: "No summary blockquote follows the title.", fix: "Add '> One or two sentences about the business.' under the title." });
  }
  if (parsed.baseUrl) {
    try {
      const u = new URL(parsed.baseUrl);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
    } catch {
      errors.push({ level: "error", code: "invalid_base_url", message: `"Base URL:" is not an absolute http(s) URL: ${parsed.baseUrl}` });
    }
  }

  const headings = new Map<string, number>();
  for (const s of parsed.sections) {
    const key = s.heading.toLowerCase();
    headings.set(key, (headings.get(key) ?? 0) + 1);
    for (const l of s.links) {
      const problem = linkProblem(l.url);
      if (problem) {
        errors.push({ level: "error", code: "broken_link", message: `Line ${l.line}: link "${l.title}" has an ${problem}${l.url ? ` (${l.url})` : ""}.`, path: `line ${l.line}`, fix: "Use an absolute https:// URL or a relative path." });
      }
      if (!l.title) warnings.push({ level: "warning", code: "empty_link_title", message: `Line ${l.line}: link has an empty title.`, path: `line ${l.line}` });
    }
  }
  for (const [h, n] of headings) {
    if (n > 1) warnings.push({ level: "warning", code: "duplicate_section", message: `Section "${h}" appears ${n} times.`, fix: "Merge the duplicate sections." });
  }

  const booking = parsed.sections.find((s) => /book|reserv|hold|appointment/i.test(s.heading));
  const allText = [parsed.summary ?? "", ...parsed.details, ...parsed.sections.flatMap((s) => [...s.items, ...s.links.map((l) => `${l.title} ${l.url} ${l.notes ?? ""}`)])].join("\n");
  if (!booking) {
    warnings.push({ level: "warning", code: "missing_booking_section", message: 'No "## Booking" section.', fix: 'Add a "## Booking" section that links the availability and hold endpoints.' });
  } else if (booking.links.length === 0 && !/contact|no online booking/i.test(booking.items.join(" "))) {
    warnings.push({ level: "warning", code: "missing_booking_link", message: `The "${booking.heading}" section has no links to a booking or availability endpoint.`, path: `line ${booking.line}` });
  }
  if (!/pending[_ ]owner[_ ]approval|owner approv/i.test(allText)) {
    warnings.push({ level: "warning", code: "missing_hold_policy", message: "The file does not say that a hold waits for owner approval.", fix: "State that holds stay pending until the owner approves them." });
  }
  if (!parsed.details.some((d) => /^time ?zone:/i.test(d))) {
    warnings.push({ level: "warning", code: "missing_timezone", message: "No 'Time zone:' detail is listed.", fix: 'Add "- Time zone: America/Los_Angeles".' });
  }
  if (!parsed.details.some((d) => /^address:/i.test(d))) {
    warnings.push({ level: "warning", code: "missing_address", message: "No 'Address:' detail is listed." });
  }

  return { ok: errors.length === 0, errors, warnings, parsed };
}
