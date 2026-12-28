/**
 * schema.org JSON-LD extraction and validation for local businesses.
 */

import type {
  ActionTruth,
  Diagnostic,
  ExtractionResult,
  JsonLdBlock,
  LocalBusinessTruth,
  OfferTruth,
  OpeningHoursTruth,
  PolicyTruth,
  PostalAddressTruth,
} from "./types.js";

type Node = Record<string, unknown>;

/**
 * Local-business types an agent can book or visit. Includes LocalBusiness
 * subtypes and place types commonly used by venues that are not LocalBusiness
 * subtypes in schema.org (EventVenue, CivicStructure, TouristAttraction).
 */
export const LOCAL_BUSINESS_TYPES: ReadonlySet<string> = new Set([
  "LocalBusiness",
  "EventVenue",
  "CivicStructure",
  "TouristAttraction",
  "PlaceOfWorship",
  "Museum",
  "Park",
  "Campground",
  "Accommodation",
  "LodgingBusiness",
  "Hotel",
  "Motel",
  "Hostel",
  "BedAndBreakfast",
  "Resort",
  "VacationRental",
  "FoodEstablishment",
  "Restaurant",
  "CafeOrCoffeeShop",
  "Bakery",
  "BarOrPub",
  "Brewery",
  "Winery",
  "Distillery",
  "FastFoodRestaurant",
  "IceCreamShop",
  "FoodTruck",
  "Caterer",
  "HealthAndBeautyBusiness",
  "BeautySalon",
  "HairSalon",
  "NailSalon",
  "DaySpa",
  "TattooParlor",
  "HealthClub",
  "ExerciseGym",
  "SportsActivityLocation",
  "GolfCourse",
  "TennisComplex",
  "PublicSwimmingPool",
  "SkiResort",
  "EntertainmentBusiness",
  "NightClub",
  "ComedyClub",
  "MovieTheater",
  "ArtGallery",
  "MedicalBusiness",
  "MedicalClinic",
  "Dentist",
  "Physician",
  "Optician",
  "Pharmacy",
  "VeterinaryCare",
  "Physiotherapy",
  "ProfessionalService",
  "LegalService",
  "AccountingService",
  "RealEstateAgent",
  "TravelAgency",
  "EmploymentAgency",
  "FinancialService",
  "InsuranceAgency",
  "Store",
  "Florist",
  "ClothingStore",
  "JewelryStore",
  "BookStore",
  "PetStore",
  "HardwareStore",
  "FurnitureStore",
  "GardenStore",
  "GroceryStore",
  "ShoppingCenter",
  "AutomotiveBusiness",
  "AutoRepair",
  "AutoRental",
  "AutoWash",
  "GasStation",
  "HomeAndConstructionBusiness",
  "Electrician",
  "Plumber",
  "GeneralContractor",
  "HousePainter",
  "Locksmith",
  "MovingCompany",
  "RoofingContractor",
  "HVACBusiness",
  "ChildCare",
  "DryCleaningOrLaundry",
  "Library",
  "SelfStorage",
  "EmergencyService",
  "GovernmentOffice",
  "TouristInformationCenter",
  "AnimalShelter",
  "RadioStation",
  "TelevisionStation",
  "InternetCafe",
  "TattooParlor",
]);

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const TYPE_ATTR_RE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#0*34;/g, '"')
    .replace(/&#x0*22;/gi, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** Returns the raw text of every <script type="application/ld+json"> block. */
export function findJsonLdBlocks(html: string): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(SCRIPT_RE)) {
    const attrs = match[1] ?? "";
    const typeMatch = TYPE_ATTR_RE.exec(attrs);
    const type = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? "").trim().toLowerCase();
    if (type.split(";")[0]?.trim() !== "application/ld+json") continue;
    let body = match[2] ?? "";
    body = body.replace(/^\s*<!--/, "").replace(/-->\s*$/, "");
    body = body.replace(/^\s*\/\/\s*<!\[CDATA\[/, "").replace(/\/\/\s*\]\]>\s*$/, "");
    body = body.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "");
    out.push(body.replace(/^\uFEFF/, "").trim());
  }
  return out;
}

function localName(type: string): string {
  const trimmed = type.trim();
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("#"), trimmed.lastIndexOf(":"));
  return cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
}

function typesOf(node: Node): string[] {
  const raw = node["@type"];
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const out: string[] = [];
  for (const t of list) {
    if (typeof t === "string") {
      const name = localName(t);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

function isBusiness(node: Node): boolean {
  return typesOf(node).some((t) => LOCAL_BUSINESS_TYPES.has(t));
}

/** Collects every node that has an @id and more than just the @id. */
function indexIds(value: unknown, map: Map<string, Node>): void {
  if (Array.isArray(value)) {
    for (const v of value) indexIds(v, map);
    return;
  }
  if (!isNode(value)) return;
  const id = value["@id"];
  if (typeof id === "string" && Object.keys(value).some((k) => k !== "@id") && !map.has(id)) {
    map.set(id, value);
  }
  for (const [k, v] of Object.entries(value)) {
    if (k !== "@id") indexIds(v, map);
  }
}

function resolveRefs(value: unknown, map: Map<string, Node>, trail: Set<string>, depth = 0): unknown {
  if (depth > 32) return value;
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, map, trail, depth + 1));
  if (!isNode(value)) return value;
  const id = value["@id"];
  const others = Object.keys(value).filter((k) => k !== "@id");
  if (typeof id === "string" && others.length === 0 && map.has(id) && !trail.has(id)) {
    const next = new Set(trail);
    next.add(id);
    return resolveRefs(map.get(id), map, next, depth + 1);
  }
  const out: Node = {};
  for (const [k, v] of Object.entries(value)) out[k] = k === "@id" ? v : resolveRefs(v, map, trail, depth + 1);
  return out;
}

function collectBusinesses(value: unknown, out: Node[], seen: Set<Node>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectBusinesses(v, out, seen);
    return;
  }
  if (!isNode(value) || seen.has(value)) return;
  seen.add(value);
  if (isBusiness(value)) out.push(value);
  for (const [k, v] of Object.entries(value)) {
    if (k === "@context") continue;
    collectBusinesses(v, out, seen);
  }
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") {
    const t = value.trim();
    return t ? t : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (isNode(value)) {
    // Language maps ({ "@value": ..., "@language": ... }) and named things.
    return text(value["@value"]) ?? text(value["name"]);
  }
  if (Array.isArray(value)) {
    for (const v of value) {
      const t = text(v);
      if (t) return t;
    }
  }
  return undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return undefined;
    return Number(cleaned);
  }
  if (isNode(value)) return num(value["@value"]) ?? num(value["value"]) ?? num(value["maxValue"]);
  if (Array.isArray(value)) {
    for (const v of value) {
      const n = num(v);
      if (n !== undefined) return n;
    }
  }
  return undefined;
}

function stringList(value: unknown): string[] {
  const out: string[] = [];
  for (const v of asArray(value)) {
    if (typeof v === "string") {
      for (const part of v.split(/\s*,\s*/)) if (part.trim()) out.push(part.trim());
    } else {
      const t = text(v);
      if (t) out.push(t);
    }
  }
  return out;
}

function readAddress(value: unknown): { address?: PostalAddressTruth; addressText?: string } {
  for (const v of asArray(value)) {
    if (typeof v === "string" && v.trim()) return { addressText: v.trim() };
    if (!isNode(v)) continue;
    const address: PostalAddressTruth = {};
    const street = text(v["streetAddress"]);
    const locality = text(v["addressLocality"]);
    const region = text(v["addressRegion"]);
    const postal = text(v["postalCode"]);
    const country = text(v["addressCountry"]);
    if (street) address.streetAddress = street;
    if (locality) address.addressLocality = locality;
    if (region) address.addressRegion = region;
    if (postal) address.postalCode = postal;
    if (country) address.addressCountry = country;
    if (Object.keys(address).length > 0) return { address };
  }
  return {};
}

function readGeo(node: Node): { latitude: number; longitude: number } | undefined {
  for (const g of asArray(node["geo"])) {
    if (!isNode(g)) continue;
    const latitude = num(g["latitude"]);
    const longitude = num(g["longitude"]);
    if (latitude !== undefined && longitude !== undefined) return { latitude, longitude };
  }
  const latitude = num(node["latitude"]);
  const longitude = num(node["longitude"]);
  if (latitude !== undefined && longitude !== undefined) return { latitude, longitude };
  return undefined;
}

function readCapacity(node: Node): number | undefined {
  const direct = num(node["maximumAttendeeCapacity"]);
  if (direct !== undefined) return direct;
  for (const key of ["maximumOccupancy", "occupancy"]) {
    for (const o of asArray(node[key])) {
      const n = isNode(o) ? num(o["maxValue"]) ?? num(o["value"]) : num(o);
      if (n !== undefined) return n;
    }
  }
  for (const c of asArray(node["containsPlace"])) {
    if (isNode(c)) {
      const n = readCapacity(c);
      if (n !== undefined) return n;
    }
  }
  return undefined;
}

function readOffers(node: Node): OfferTruth[] {
  const out: OfferTruth[] = [];
  const sources = [...asArray(node["offers"]), ...asArray(node["makesOffer"])];
  const visit = (offer: unknown, depth: number): void => {
    if (depth > 4) return;
    if (Array.isArray(offer)) {
      for (const o of offer) visit(o, depth + 1);
      return;
    }
    if (!isNode(offer)) return;
    if (offer["itemOffered"] !== undefined && offer["price"] === undefined && offer["lowPrice"] === undefined) {
      // Offer wrapping an item; still read its own price fields below if present.
    }
    const nested = [...asArray(offer["offers"]), ...asArray(offer["itemListElement"])];
    const o: OfferTruth = {};
    const name = text(offer["name"]) ?? (isNode(offer["itemOffered"]) ? text(offer["itemOffered"]["name"]) : undefined);
    if (name) o.name = name;
    const price = num(offer["price"]);
    if (price !== undefined) o.price = price;
    const low = num(offer["lowPrice"]);
    if (low !== undefined) o.minPrice = low;
    const high = num(offer["highPrice"]);
    if (high !== undefined) o.maxPrice = high;
    let currency = text(offer["priceCurrency"]);
    const spec = asArray(offer["priceSpecification"])[0];
    if (price === undefined && isNode(spec)) {
      const p = num(spec["price"]);
      if (p !== undefined) o.price = p;
      const min = num(spec["minPrice"]);
      if (min !== undefined) o.minPrice = min;
      const max = num(spec["maxPrice"]);
      if (max !== undefined) o.maxPrice = max;
      currency = currency ?? text(spec["priceCurrency"]);
      const unit = text(spec["unitText"]) ?? text(spec["unitCode"]);
      if (unit) o.unitText = unit;
    }
    if (currency) o.priceCurrency = currency.toUpperCase();
    const availability = text(offer["availability"]);
    if (availability) o.availability = localName(availability);
    const url = text(offer["url"]);
    if (url) o.url = url;
    const validFrom = text(offer["validFrom"]);
    if (validFrom) o.validFrom = validFrom;
    const validThrough = text(offer["validThrough"]) ?? text(offer["priceValidUntil"]);
    if (validThrough) o.validThrough = validThrough;
    if (Object.keys(o).length > 0) out.push(o);
    for (const n of nested) visit(n, depth + 1);
  };
  for (const s of sources) visit(s, 0);
  return out;
}

const DAY_ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "PublicHolidays"];

function readOpeningHours(node: Node): { specs: OpeningHoursTruth[]; textLines: string[] } {
  const specs: OpeningHoursTruth[] = [];
  for (const s of asArray(node["openingHoursSpecification"])) {
    if (!isNode(s)) continue;
    const days: string[] = [];
    for (const d of asArray(s["dayOfWeek"])) {
      const name = typeof d === "string" ? localName(d) : text(d);
      if (name && !days.includes(name)) days.push(name);
    }
    days.sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
    const spec: OpeningHoursTruth = { days };
    const opens = text(s["opens"]);
    const closes = text(s["closes"]);
    if (opens) spec.opens = opens;
    if (closes) spec.closes = closes;
    const validFrom = text(s["validFrom"]);
    if (validFrom) spec.validFrom = validFrom;
    const validThrough = text(s["validThrough"]);
    if (validThrough) spec.validThrough = validThrough;
    specs.push(spec);
  }
  const textLines = stringList(node["openingHours"]);
  return { specs, textLines };
}

function readActions(node: Node): ActionTruth[] {
  const out: ActionTruth[] = [];
  const visit = (a: unknown, depth: number): void => {
    if (depth > 3) return;
    if (Array.isArray(a)) {
      for (const x of a) visit(x, depth + 1);
      return;
    }
    if (typeof a === "string") return;
    if (!isNode(a)) return;
    const types = typesOf(a);
    const action: ActionTruth = { type: types[0] ?? "Action" };
    const name = text(a["name"]);
    if (name) action.name = name;
    let target: string | undefined;
    for (const t of asArray(a["target"])) {
      if (typeof t === "string" && t.trim()) {
        target = t.trim();
        break;
      }
      if (isNode(t)) {
        target = text(t["urlTemplate"]) ?? text(t["url"]);
        if (target) break;
      }
    }
    if (target) action.target = target.replace(/\{[^}]*\}\s*$/, "").replace(/[?&]$/, "");
    out.push(action);
    for (const r of asArray(a["result"])) visit(r, depth + 1);
  };
  visit(node["potentialAction"], 0);
  return out;
}

const TIMEZONE_NAMES = new Set(["timezone", "time zone", "time_zone", "tz", "iana timezone", "iana time zone"]);

function readAdditionalProperties(node: Node): { timezone?: string; policies: PolicyTruth[]; endpoints: Record<string, string> } {
  const policies: PolicyTruth[] = [];
  const endpoints: Record<string, string> = {};
  let timezone: string | undefined;
  for (const p of asArray(node["additionalProperty"])) {
    if (!isNode(p)) continue;
    const name = text(p["name"]) ?? text(p["propertyID"]);
    const value = text(p["value"]);
    if (!name || value === undefined) continue;
    const lower = name.toLowerCase();
    if (TIMEZONE_NAMES.has(lower)) {
      timezone = timezone ?? value;
      continue;
    }
    if (/endpoint|url$/i.test(lower) && /^https?:\/\//i.test(value)) {
      endpoints[lower] = value;
      continue;
    }
    policies.push({ name, value });
  }
  return { timezone, policies, endpoints };
}

function readTimezone(node: Node, fromProps: string | undefined): string | undefined {
  const direct = text(node["timezone"]) ?? text(node["timeZone"]) ?? text(node["x-timezone"]);
  if (direct) return direct;
  if (fromProps) return fromProps;
  for (const loc of asArray(node["location"])) {
    if (isNode(loc)) {
      const t = text(loc["timezone"]) ?? text(loc["timeZone"]);
      if (t) return t;
    }
  }
  return undefined;
}

function bool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "yes", "1"].includes(v)) return true;
    if (["false", "no", "0"].includes(v)) return false;
  }
  if (isNode(value)) return bool(value["@value"]);
  return undefined;
}

function classifyEndpoints(node: Node, actions: ActionTruth[], extra: Record<string, string>): LocalBusinessTruth["endpoints"] {
  const endpoints: LocalBusinessTruth["endpoints"] = {};
  for (const [k, v] of Object.entries(extra)) {
    if (k.includes("availab")) endpoints.availability ??= v;
    else if (k.includes("status")) endpoints.holdStatus ??= v;
    else if (k.includes("book") || k.includes("reserv") || k.includes("hold")) endpoints.booking ??= v;
  }
  for (const key of ["bookingUrl", "reservationUrl", "bookingPage"]) {
    const v = text(node[key]);
    if (v && /^https?:\/\//i.test(v)) endpoints.booking ??= v;
  }
  for (const a of actions) {
    if (!a.target) continue;
    const label = `${a.type} ${a.name ?? ""} ${a.target}`.toLowerCase();
    if (/availab|calendar|schedule/.test(label) && !/reserve/.test(a.type.toLowerCase())) {
      endpoints.availability ??= a.target;
    } else if (/holdstatus|hold-status|hold_status|status/.test(label)) {
      endpoints.holdStatus ??= a.target;
    } else if (/reserve|book|order|buy|rent|hold|appointment|quote/.test(label)) {
      endpoints.booking ??= a.target;
    }
  }
  return endpoints;
}

function normalizeBusiness(node: Node, index: number): LocalBusinessTruth {
  const props = readAdditionalProperties(node);
  const actions = readActions(node);
  const hours = readOpeningHours(node);
  const truth: LocalBusinessTruth = {
    index,
    types: typesOf(node),
    offers: readOffers(node),
    openingHours: hours.specs,
    openingHoursText: hours.textLines,
    policies: props.policies,
    actions,
    endpoints: classifyEndpoints(node, actions, props.endpoints),
    sameAs: stringList(node["sameAs"]).filter((s) => /^https?:\/\//i.test(s)),
  };
  const id = typeof node["@id"] === "string" ? node["@id"] : undefined;
  if (id) truth.id = id;
  const name = text(node["name"]) ?? text(node["legalName"]);
  if (name) truth.name = name;
  const url = text(node["url"]);
  if (url) truth.url = url;
  const description = text(node["description"]);
  if (description) truth.description = description;
  const telephone = text(node["telephone"]);
  if (telephone) truth.telephone = telephone;
  const email = text(node["email"]);
  if (email) truth.email = email.replace(/^mailto:/i, "");

  let addr = readAddress(node["address"]);
  if (!addr.address && !addr.addressText) {
    for (const loc of asArray(node["location"])) {
      if (isNode(loc)) {
        addr = readAddress(loc["address"]);
        if (addr.address || addr.addressText) break;
      }
    }
  }
  if (addr.address) truth.address = addr.address;
  if (addr.addressText) truth.addressText = addr.addressText;

  const geo = readGeo(node);
  if (geo) truth.geo = geo;
  const timezone = readTimezone(node, props.timezone);
  if (timezone) truth.timezone = timezone;
  const capacity = readCapacity(node);
  if (capacity !== undefined) truth.capacity = capacity;
  const priceRange = text(node["priceRange"]);
  if (priceRange) truth.priceRange = priceRange;
  const currencies = stringList(node["currenciesAccepted"]).map((c) => c.toUpperCase());
  if (currencies.length) truth.currenciesAccepted = currencies;
  const payment = stringList(node["paymentAccepted"]);
  if (payment.length) truth.paymentAccepted = payment;
  const accepts = bool(node["acceptsReservations"]);
  if (accepts !== undefined) truth.acceptsReservations = accepts;

  for (const key of ["petsAllowed", "smokingAllowed", "isAccessibleForFree"] as const) {
    const v = node[key];
    if (typeof v === "boolean") truth.policies.push({ name: key, value: String(v) });
  }
  const terms = text(node["termsOfService"]);
  if (terms) truth.policies.push({ name: "termsOfService", value: terms });
  return truth;
}

/**
 * Extracts every local business described by schema.org JSON-LD in an HTML page.
 * Handles single objects, arrays, @graph, @id references, and nested places.
 * Malformed blocks are reported in diagnostics instead of throwing.
 */
export function extractLocalTruth(html: string): ExtractionResult {
  const diagnostics: Diagnostic[] = [];
  const blocks: JsonLdBlock[] = [];
  const businesses: LocalBusinessTruth[] = [];
  const rawBlocks = findJsonLdBlocks(typeof html === "string" ? html : "");

  rawBlocks.forEach((raw, index) => {
    if (!raw) {
      blocks.push({ index, ok: false, error: "empty block" });
      diagnostics.push({
        level: "warning",
        code: "jsonld_empty",
        message: `JSON-LD block ${index + 1} is empty.`,
        fix: "Remove the empty script block or add the business data.",
      });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (first) {
      try {
        parsed = JSON.parse(decodeEntities(raw));
      } catch {
        const message = first instanceof Error ? first.message : String(first);
        blocks.push({ index, ok: false, error: message });
        diagnostics.push({
          level: "error",
          code: "jsonld_parse_error",
          message: `JSON-LD block ${index + 1} is not valid JSON: ${message}`,
          path: `script[type="application/ld+json"][${index}]`,
          fix: "Check for trailing commas, unquoted keys, comments, or unescaped quotes inside strings.",
        });
        return;
      }
    }
    blocks.push({ index, ok: true });
    const ids = new Map<string, Node>();
    indexIds(parsed, ids);
    const resolved = resolveRefs(parsed, ids, new Set());
    const found: Node[] = [];
    collectBusinesses(resolved, found, new Set());
    for (const node of found) {
      // The same business can appear twice when an @id reference points back to it.
      const id = typeof node["@id"] === "string" ? node["@id"] : undefined;
      if (id && businesses.some((b) => b.id === id && JSON.stringify(normalizeBusiness(node, b.index)) === JSON.stringify(b))) continue;
      businesses.push(normalizeBusiness(node, businesses.length));
    }
  });

  if (rawBlocks.length === 0) {
    diagnostics.push({
      level: "error",
      code: "jsonld_missing",
      message: "No <script type=\"application/ld+json\"> block found.",
      fix: "Add a JSON-LD block describing the business with schema.org LocalBusiness, EventVenue, or a subtype.",
    });
  } else if (businesses.length === 0 && blocks.some((b) => b.ok)) {
    diagnostics.push({
      level: "error",
      code: "no_local_business",
      message: "JSON-LD was found, but none of it describes a local business, venue, lodging, or food establishment.",
      fix: 'Set "@type" to LocalBusiness, EventVenue, LodgingBusiness, FoodEstablishment, or a subtype.',
    });
  }

  return { businesses, blocks, diagnostics };
}

export interface BusinessValidation {
  index: number;
  name?: string;
  types: string[];
  ok: boolean;
  score: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  info: Diagnostic[];
}

export interface ValidationReport {
  /** True when there are no errors. Warnings do not fail validation. */
  ok: boolean;
  /** 0-100 readiness score for booking agents, averaged over businesses. */
  score: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  info: Diagnostic[];
  businesses: LocalBusinessTruth[];
  results: BusinessValidation[];
  blocks: JsonLdBlock[];
}

const IANA_LIKE = /^(?:UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/;
const CURRENCY = /^[A-Z]{3}$/;

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function validateBusiness(b: LocalBusinessTruth): BusinessValidation {
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const info: Diagnostic[] = [];
  const at = (field: string) => `business[${b.index}].${field}`;
  let score = 0;

  // Name (20)
  if (b.name) score += 20;
  else errors.push({ level: "error", code: "missing_name", message: "The business has no name.", path: at("name"), fix: 'Add "name".' });

  // Address or geo (15)
  const a = b.address;
  if (a || b.addressText || b.geo) {
    score += 8;
    if (a?.addressLocality) score += 4;
    else if (!b.addressText) warnings.push({ level: "warning", code: "missing_locality", message: "The address has no city or locality.", path: at("address.addressLocality"), fix: 'Add "addressLocality" to the PostalAddress.' });
    if (a?.addressCountry) score += 3;
    else if (!b.addressText) warnings.push({ level: "warning", code: "missing_country", message: "The address has no country.", path: at("address.addressCountry"), fix: 'Add "addressCountry" (ISO 3166-1 alpha-2, e.g. "US").' });
    if (a?.streetAddress || b.addressText) score += 0;
    else info.push({ level: "info", code: "missing_street", message: "The address has no street address.", path: at("address.streetAddress") });
  } else {
    errors.push({ level: "error", code: "missing_address", message: "The business has no address and no geo coordinates.", path: at("address"), fix: 'Add "address" as a PostalAddress with streetAddress, addressLocality, and addressCountry.' });
  }

  // Time zone (10)
  if (b.timezone) {
    if (IANA_LIKE.test(b.timezone)) score += 10;
    else {
      score += 4;
      warnings.push({ level: "warning", code: "timezone_not_iana", message: `Time zone "${b.timezone}" is not an IANA name.`, path: at("timezone"), fix: 'Use an IANA time zone such as "America/Los_Angeles" or "Europe/London".' });
    }
  } else {
    warnings.push({ level: "warning", code: "missing_timezone", message: "No time zone is published, so agents cannot tell which local time a date or slot refers to.", path: at("timezone"), fix: 'Add an additionalProperty named "timezone" with an IANA value, e.g. "America/Los_Angeles".' });
  }

  // Capacity (10)
  if (b.capacity !== undefined) {
    if (b.capacity > 0 && Number.isInteger(b.capacity)) score += 10;
    else warnings.push({ level: "warning", code: "invalid_capacity", message: `Capacity ${b.capacity} is not a positive whole number.`, path: at("maximumAttendeeCapacity"), fix: "Use a positive integer." });
  } else {
    warnings.push({ level: "warning", code: "missing_capacity", message: "No capacity is published, so agents cannot check party size before asking for a hold.", path: at("maximumAttendeeCapacity"), fix: 'Add "maximumAttendeeCapacity" (or "occupancy" for lodging).' });
  }

  // Pricing and currency (15)
  const offerCurrencies = b.offers.map((o) => o.priceCurrency).filter((c): c is string => !!c);
  const hasPrice = b.offers.some((o) => o.price !== undefined || o.minPrice !== undefined || o.maxPrice !== undefined);
  if (hasPrice || b.priceRange) score += 8;
  else warnings.push({ level: "warning", code: "missing_pricing", message: "No price, price range, or offer is published.", path: at("offers"), fix: 'Add "priceRange" or "offers" with "price" and "priceCurrency".' });
  const currencies = [...offerCurrencies, ...(b.currenciesAccepted ?? [])];
  if (currencies.length) {
    const bad = currencies.filter((c) => !CURRENCY.test(c));
    if (bad.length === 0) score += 7;
    else warnings.push({ level: "warning", code: "invalid_currency", message: `Currency ${bad.map((c) => `"${c}"`).join(", ")} is not a 3-letter ISO 4217 code.`, path: at("offers.priceCurrency"), fix: 'Use codes such as "USD", "GBP", or "EUR".' });
  } else if (hasPrice) {
    warnings.push({ level: "warning", code: "missing_currency", message: "Prices are published without a currency.", path: at("offers.priceCurrency"), fix: 'Add "priceCurrency" to each offer.' });
  } else {
    info.push({ level: "info", code: "missing_currency", message: "No currency is published.", path: at("currenciesAccepted") });
  }

  // Policies (10)
  if (b.policies.length) score += 10;
  else warnings.push({ level: "warning", code: "missing_policies", message: "No booking policies (deposit, cancellation, minimum hire) are published.", path: at("additionalProperty"), fix: 'Add additionalProperty entries such as { "name": "cancellationPolicy", "value": "..." }.' });

  // Booking and availability endpoints (15)
  if (b.endpoints.booking) {
    if (isHttpUrl(b.endpoints.booking)) score += 10;
    else warnings.push({ level: "warning", code: "invalid_booking_url", message: `Booking target "${b.endpoints.booking}" is not an absolute http(s) URL.`, path: at("potentialAction"), fix: "Use an absolute URL." });
  } else if (b.acceptsReservations === true) {
    score += 4;
    warnings.push({ level: "warning", code: "missing_booking_endpoint", message: "The business accepts reservations but publishes no booking URL or ReserveAction target.", path: at("potentialAction"), fix: 'Add a "potentialAction" of type "ReserveAction" with a "target" URL.' });
  } else {
    warnings.push({ level: "warning", code: "missing_booking_endpoint", message: "No booking URL or ReserveAction target is published.", path: at("potentialAction"), fix: 'Add a "potentialAction" of type "ReserveAction" with a "target" URL.' });
  }
  if (b.endpoints.availability) score += 5;
  else info.push({ level: "info", code: "missing_availability_endpoint", message: "No availability endpoint is published; agents can only read opening hours.", path: at("potentialAction"), fix: 'Add an additionalProperty named "availabilityEndpoint" with the URL that answers availability questions.' });

  // Useful extras (5)
  if (b.url) {
    if (isHttpUrl(b.url)) score += 3;
    else warnings.push({ level: "warning", code: "invalid_url", message: `"url" is not an absolute http(s) URL: ${b.url}`, path: at("url"), fix: "Use an absolute URL." });
  } else info.push({ level: "info", code: "missing_url", message: "No website URL is published.", path: at("url") });
  if (b.openingHours.length || b.openingHoursText.length) score += 2;
  else info.push({ level: "info", code: "missing_opening_hours", message: "No opening hours are published.", path: at("openingHoursSpecification") });

  if (b.geo && (Math.abs(b.geo.latitude) > 90 || Math.abs(b.geo.longitude) > 180)) {
    warnings.push({ level: "warning", code: "invalid_geo", message: "Geo coordinates are out of range.", path: at("geo"), fix: "Latitude must be within -90..90 and longitude within -180..180." });
  }

  return {
    index: b.index,
    ...(b.name ? { name: b.name } : {}),
    types: b.types,
    ok: errors.length === 0,
    score: Math.max(0, Math.min(100, Math.round(score))),
    errors,
    warnings,
    info,
  };
}

/**
 * Validates the local-business truth in an HTML page (or in an earlier
 * extraction) and returns errors, warnings, and a 0-100 readiness score.
 */
export function validateLocalTruth(input: string | ExtractionResult): ValidationReport {
  const extraction = typeof input === "string" ? extractLocalTruth(input) : input;
  const errors = extraction.diagnostics.filter((d) => d.level === "error");
  const warnings = extraction.diagnostics.filter((d) => d.level === "warning");
  const info = extraction.diagnostics.filter((d) => d.level === "info");
  const results = extraction.businesses.map(validateBusiness);
  for (const r of results) {
    errors.push(...r.errors);
    warnings.push(...r.warnings);
    info.push(...r.info);
  }
  const score = results.length ? Math.round(results.reduce((s, r) => s + r.score, 0) / results.length) : 0;
  return {
    ok: errors.length === 0 && results.length > 0,
    score: errors.some((e) => e.code === "jsonld_missing" || e.code === "no_local_business") ? 0 : score,
    errors,
    warnings,
    info,
    businesses: extraction.businesses,
    results,
    blocks: extraction.blocks,
  };
}

/** Formats a PostalAddress as one line. */
export function formatAddress(b: LocalBusinessTruth): string | undefined {
  if (b.addressText) return b.addressText;
  const a = b.address;
  if (!a) return undefined;
  const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry].filter(Boolean);
  return parts.length ? parts.join(", ") : undefined;
}
