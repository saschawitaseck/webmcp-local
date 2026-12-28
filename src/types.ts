/** Shared types for webmcp-local. */

export type DiagnosticLevel = "error" | "warning" | "info";

/** One actionable finding from a validator. */
export interface Diagnostic {
  level: DiagnosticLevel;
  /** Stable machine-readable code, e.g. "missing_timezone". */
  code: string;
  message: string;
  /** JSON path or line reference the finding applies to. */
  path?: string;
  /** What to change to fix it. */
  fix?: string;
}

export interface PostalAddressTruth {
  streetAddress?: string;
  addressLocality?: string;
  addressRegion?: string;
  postalCode?: string;
  addressCountry?: string;
}

export interface GeoTruth {
  latitude: number;
  longitude: number;
}

export interface OfferTruth {
  name?: string;
  price?: number;
  minPrice?: number;
  maxPrice?: number;
  priceCurrency?: string;
  unitText?: string;
  availability?: string;
  url?: string;
  validFrom?: string;
  validThrough?: string;
}

export interface OpeningHoursTruth {
  days: string[];
  opens?: string;
  closes?: string;
  validFrom?: string;
  validThrough?: string;
}

export interface ActionTruth {
  type: string;
  name?: string;
  /** Resolved target URL (from a string target, EntryPoint.urlTemplate or EntryPoint.url). */
  target?: string;
}

export interface PolicyTruth {
  name: string;
  value: string;
}

export interface BookingEndpoints {
  /** Page or endpoint where a booking or hold can be requested. */
  booking?: string;
  /** Endpoint that answers availability questions. */
  availability?: string;
  /** Endpoint that returns the status of a hold. */
  holdStatus?: string;
}

/** Canonical facts about one local business, normalized from schema.org JSON-LD. */
export interface LocalBusinessTruth {
  /** Position of the business in document order, starting at 0. */
  index: number;
  id?: string;
  types: string[];
  name?: string;
  url?: string;
  description?: string;
  telephone?: string;
  email?: string;
  address?: PostalAddressTruth;
  /** Address given as a single string, when the page does not use PostalAddress. */
  addressText?: string;
  geo?: GeoTruth;
  /** IANA time zone, e.g. "America/Los_Angeles", when published. */
  timezone?: string;
  capacity?: number;
  priceRange?: string;
  currenciesAccepted?: string[];
  paymentAccepted?: string[];
  offers: OfferTruth[];
  openingHours: OpeningHoursTruth[];
  /** openingHours in the compact text form, e.g. "Mo-Fr 09:00-17:00". */
  openingHoursText: string[];
  policies: PolicyTruth[];
  actions: ActionTruth[];
  endpoints: BookingEndpoints;
  acceptsReservations?: boolean;
  sameAs: string[];
}

export interface JsonLdBlock {
  /** Position of the script block in document order, starting at 0. */
  index: number;
  ok: boolean;
  error?: string;
}

export interface ExtractionResult {
  businesses: LocalBusinessTruth[];
  blocks: JsonLdBlock[];
  diagnostics: Diagnostic[];
}
