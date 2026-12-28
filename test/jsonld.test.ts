import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractLocalTruth, findJsonLdBlocks, validateLocalTruth } from "../src/index.js";

const cedar = readFileSync(new URL("../examples/cedar-creek-barn.html", import.meta.url), "utf8");
const harbor = readFileSync(new URL("../examples/harborview-conservatory.html", import.meta.url), "utf8");

const page = (json: string, attrs = 'type="application/ld+json"') => `<html><head><script ${attrs}>${json}</script></head></html>`;

describe("extractLocalTruth", () => {
  it("reads a complete EventVenue from an @graph and resolves @id references", () => {
    const { businesses, diagnostics } = extractLocalTruth(cedar);
    expect(diagnostics).toEqual([]);
    expect(businesses).toHaveLength(1);
    const b = businesses[0]!;
    expect(b.name).toBe("Cedar Creek Barn");
    expect(b.types).toEqual(["EventVenue"]);
    expect(b.address).toEqual({
      streetAddress: "4180 Cedar Creek Road",
      addressLocality: "Portland",
      addressRegion: "OR",
      postalCode: "97219",
      addressCountry: "US",
    });
    expect(b.timezone).toBe("America/Los_Angeles");
    expect(b.capacity).toBe(180);
    expect(b.offers.map((o) => o.price)).toEqual([4500, 2800]);
    expect(b.endpoints.booking).toBe("https://cedarcreekbarn.example/api/holds");
    expect(b.endpoints.availability).toBe("https://cedarcreekbarn.example/api/availability");
    expect(b.openingHours[0]!.days).toEqual(["Friday", "Saturday", "Sunday"]);
    expect(b.policies.map((p) => p.name)).toEqual(["deposit", "cancellationPolicy", "minimumHire"]);
    expect(b.geo).toEqual({ latitude: 45.5231, longitude: -122.6765 });
  });

  it("reads top-level arrays, type arrays, string addresses, and reports malformed blocks", () => {
    const { businesses, blocks, diagnostics } = extractLocalTruth(harbor);
    expect(businesses.map((b) => b.name)).toEqual(["Harborview Conservatory", "Quayside Kitchen"]);
    expect(businesses[0]!.types).toEqual(["EventVenue", "CivicStructure"]);
    expect(businesses[0]!.addressText).toBe("3 Quayside Walk, Bristol, UK");
    expect(businesses[0]!.capacity).toBe(120);
    expect(businesses[1]!.acceptsReservations).toBe(true);
    expect(blocks.map((b) => b.ok)).toEqual([true, false]);
    expect(diagnostics.some((d) => d.code === "jsonld_parse_error" && d.level === "error")).toBe(true);
  });

  it("accepts single quotes, charset parameters, comments, CDATA, and HTML entities", () => {
    expect(findJsonLdBlocks(page('{"@type":"Restaurant","name":"A"}', "type='application/ld+json'"))).toHaveLength(1);
    expect(findJsonLdBlocks(page('{"a":1}', 'type="application/ld+json; charset=utf-8"'))).toHaveLength(1);
    const commented = extractLocalTruth(page('<!-- {"@type":"Bakery","name":"Corner Bakery"} -->'));
    expect(commented.businesses[0]!.name).toBe("Corner Bakery");
    const cdata = extractLocalTruth(page('//<![CDATA[ {"@type":"DaySpa","name":"Still Water Spa"} //]]>'));
    expect(cdata.businesses[0]!.name).toBe("Still Water Spa");
    const entities = extractLocalTruth(page('{&quot;@type&quot;:&quot;HairSalon&quot;,&quot;name&quot;:&quot;Clip &amp; Comb&quot;}'));
    expect(entities.businesses[0]!.name).toBe("Clip & Comb");
  });

  it("normalizes schema.org prefixes and full IRIs in @type", () => {
    const r = extractLocalTruth(page('{"@type":"https://schema.org/LodgingBusiness","name":"Lakeside Inn"}'));
    expect(r.businesses[0]!.types).toEqual(["LodgingBusiness"]);
    const r2 = extractLocalTruth(page('{"@type":"schema:Hotel","name":"Harbour Hotel"}'));
    expect(r2.businesses[0]!.types).toEqual(["Hotel"]);
  });

  it("finds a business nested under a WebPage mainEntity and reads lodging occupancy", () => {
    const r = extractLocalTruth(
      page(JSON.stringify({
        "@type": "WebPage",
        mainEntity: {
          "@type": "BedAndBreakfast",
          name: "Willow Lane B&B",
          location: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Portland", addressCountry: "US" } },
          occupancy: { "@type": "QuantitativeValue", maxValue: 14 },
        },
      })),
    );
    expect(r.businesses).toHaveLength(1);
    expect(r.businesses[0]!.capacity).toBe(14);
    expect(r.businesses[0]!.address?.addressLocality).toBe("Portland");
  });

  it("does not loop on circular @id references", () => {
    const r = extractLocalTruth(
      page(JSON.stringify({ "@graph": [
        { "@type": "EventVenue", "@id": "#a", name: "Loop Hall", containsPlace: { "@id": "#a" } },
      ] })),
    );
    expect(r.businesses).toHaveLength(1);
  });

  it("ignores scripts that are not JSON-LD", () => {
    expect(findJsonLdBlocks('<script type="application/json">{}</script><script>var x = 1;</script>')).toEqual([]);
  });
});

describe("validateLocalTruth", () => {
  it("passes a complete venue with a high score", () => {
    const report = validateLocalTruth(cedar);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.score).toBeGreaterThanOrEqual(95);
  });

  it("fails when there is no JSON-LD", () => {
    const report = validateLocalTruth("<html><body>Hello</body></html>");
    expect(report.ok).toBe(false);
    expect(report.score).toBe(0);
    expect(report.errors[0]!.code).toBe("jsonld_missing");
  });

  it("fails on malformed JSON-LD and keeps going", () => {
    const report = validateLocalTruth(harbor);
    expect(report.ok).toBe(false);
    expect(report.errors.map((e) => e.code)).toContain("jsonld_parse_error");
    expect(report.businesses).toHaveLength(2);
  });

  it("fails when JSON-LD describes no local business", () => {
    const report = validateLocalTruth(page('{"@type":"Article","headline":"News"}'));
    expect(report.ok).toBe(false);
    expect(report.errors[0]!.code).toBe("no_local_business");
  });

  it("reports missing name and address as errors", () => {
    const report = validateLocalTruth(page('{"@type":"EventVenue"}'));
    expect(report.errors.map((e) => e.code).sort()).toEqual(["missing_address", "missing_name"]);
  });

  it("warns about missing time zone, capacity, pricing, policies, and booking endpoint", () => {
    const report = validateLocalTruth(page('{"@type":"EventVenue","name":"Plain Hall","address":{"@type":"PostalAddress","addressLocality":"Bristol","addressCountry":"GB"}}'));
    expect(report.ok).toBe(true);
    const codes = report.warnings.map((w) => w.code);
    for (const c of ["missing_timezone", "missing_capacity", "missing_pricing", "missing_policies", "missing_booking_endpoint"]) {
      expect(codes).toContain(c);
    }
    expect(report.warnings.every((w) => typeof w.fix === "string")).toBe(true);
    expect(report.score).toBeLessThan(60);
  });

  it("warns about non-IANA time zones and bad currency codes", () => {
    const report = validateLocalTruth(
      page(JSON.stringify({
        "@type": "Restaurant",
        name: "Quayside Kitchen",
        address: "3 Quayside Walk",
        timezone: "Pacific Time",
        offers: { "@type": "Offer", price: 40, priceCurrency: "Dollars" },
      })),
    );
    const codes = report.warnings.map((w) => w.code);
    expect(codes).toContain("timezone_not_iana");
    expect(codes).toContain("invalid_currency");
  });

  it("accepts an earlier extraction result", () => {
    const extraction = extractLocalTruth(cedar);
    expect(validateLocalTruth(extraction).score).toBe(validateLocalTruth(cedar).score);
  });
});
