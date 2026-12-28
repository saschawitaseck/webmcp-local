import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractLocalTruth, generateLlmsTxt, parseLlmsTxt, validateLlmsTxt } from "../src/index.js";

const cedar = readFileSync(new URL("../examples/cedar-creek-barn.html", import.meta.url), "utf8");
const venue = extractLocalTruth(cedar).businesses[0]!;

describe("generateLlmsTxt", () => {
  it("generates a spec-shaped file with facts and booking links", () => {
    const txt = generateLlmsTxt(venue);
    expect(txt.startsWith("# Cedar Creek Barn\n\n> Event Venue in Portland, OR.")).toBe(true);
    expect(txt).toContain("Base URL: https://cedarcreekbarn.example/\n");
    expect(txt).toContain("- Time zone: America/Los_Angeles");
    expect(txt).toContain("- Capacity: 180 guests");
    expect(txt).toContain("Saturday wedding hire: 4500 USD");
    expect(txt).toContain("## Booking");
    expect(txt).toContain("- [Check availability](https://cedarcreekbarn.example/api/availability)");
    expect(txt).toContain("- [Request a booking hold](https://cedarcreekbarn.example/api/holds)");
    expect(txt).toContain("## Policies");
    expect(txt).toContain("- cancellationPolicy: Free cancellation until 60 days before the event");
    expect(txt.endsWith("\n")).toBe(true);
  });

  it("round-trips through the parser and passes validation without warnings", () => {
    const txt = generateLlmsTxt(venue);
    const v = validateLlmsTxt(txt);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.parsed.title).toBe("Cedar Creek Barn");
    expect(v.parsed.baseUrl).toBe("https://cedarcreekbarn.example/");
    const booking = v.parsed.sections.find((s) => s.heading === "Booking")!;
    expect(booking.links.map((l) => l.title)).toEqual(["Check availability", "Request a booking hold"]);
    expect(parseLlmsTxt(txt).parsed.details).toContain("Address: 4180 Cedar Creek Road, Portland, OR, 97219, US");
  });

  it("says how to get in touch when no booking endpoint exists", () => {
    const txt = generateLlmsTxt({ ...venue, endpoints: {} });
    expect(txt).toContain("No online booking endpoint is published. Contact: hello@cedarcreekbarn.example");
    expect(validateLlmsTxt(txt).errors).toEqual([]);
  });

  it("resolves relative endpoints against a base URL", () => {
    const txt = generateLlmsTxt({ ...venue, url: undefined, endpoints: { booking: "/book" } }, { baseUrl: "https://cedarcreekbarn.example" });
    expect(txt).toContain("[Request a booking hold](https://cedarcreekbarn.example/book)");
  });
});

describe("validateLlmsTxt", () => {
  it("fails without an H1 title", () => {
    const v = validateLlmsTxt("Just some text\n");
    expect(v.ok).toBe(false);
    expect(v.errors.map((e) => e.code)).toContain("content_before_h1");
    expect(validateLlmsTxt("").errors.map((e) => e.code)).toContain("missing_h1");
  });

  it("fails on a second H1", () => {
    const v = validateLlmsTxt("# One\n\n# Two\n");
    expect(v.errors.map((e) => e.code)).toContain("multiple_h1");
  });

  it("reports broken and malformed links", () => {
    const v = validateLlmsTxt("# Venue\n\n> Summary\n\n## Booking\n\n- [Empty]()\n- [Bad](https://)\n- [Spaced](https://example.com/a b)\n- [Script](javascript:alert(1))\n- [Unclosed](https://example.com\n");
    const codes = v.errors.map((e) => e.code);
    expect(codes.filter((c) => c === "broken_link")).toHaveLength(2);
    expect(codes.filter((c) => c === "malformed_link")).toHaveLength(3);
    expect(v.ok).toBe(false);
  });

  it("accepts relative links and mailto links", () => {
    const v = validateLlmsTxt("# Venue\n\n> Summary\n\n## Booking\n\n- [Book](/book): Hold request\n- [Mail](mailto:hello@example.com)\n");
    expect(v.errors).toEqual([]);
  });

  it("warns about missing booking metadata", () => {
    const v = validateLlmsTxt("# Venue\n\nSome details.\n");
    const codes = v.warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(["missing_summary", "missing_booking_section", "missing_hold_policy", "missing_timezone", "missing_address"]));
    expect(v.ok).toBe(true);
  });

  it("handles CRLF, BOM, and fenced code blocks", () => {
    const v = validateLlmsTxt("\uFEFF# Venue\r\n\r\n> Summary\r\n\r\n## Notes\r\n\r\n```\r\n# not a heading\r\n```\r\n");
    expect(v.parsed.title).toBe("Venue");
    expect(v.errors).toEqual([]);
  });

  it("flags an invalid Base URL", () => {
    const v = validateLlmsTxt("# Venue\n\n> Summary\n\nBase URL: not a url\n");
    expect(v.errors.map((e) => e.code)).toContain("invalid_base_url");
  });
});
