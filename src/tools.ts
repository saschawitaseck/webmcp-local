/**
 * W3C WebMCP tool definitions for a local business, and a browser helper
 * that registers them when the browser supports WebMCP.
 */

import { isIsoDate } from "./hash.js";
import { deriveIdempotencyKey, HoldError, HoldStateMachine, HoldStore, isHoldId, type HoldRecord } from "./holds.js";
import { formatAddress } from "./jsonld.js";
import type { LocalBusinessTruth } from "./types.js";

export type JsonSchema = Record<string, unknown>;

export type LocalToolName = "get_business_info" | "check_availability" | "request_booking_hold" | "get_hold_status";

export interface WebMcpToolDefinition {
  name: LocalToolName;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: {
    readOnlyHint: boolean;
    /** True when the call can lead to a commitment the owner must confirm. */
    consequentialHint?: boolean;
  };
}

export interface CreateToolsOptions {
  /** Include request_booking_hold. Default true. */
  includeHoldRequests?: boolean;
}

const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

/** Generates the WebMCP tool definitions for one business. */
export function createWebMcpTools(truth: LocalBusinessTruth, options: CreateToolsOptions = {}): WebMcpToolDefinition[] {
  const who = truth.name ? truth.name : "this business";
  const tools: WebMcpToolDefinition[] = [
    {
      name: "get_business_info",
      title: `About ${who}`,
      description: `Returns the published facts about ${who}: name, address, time zone, capacity, prices, opening hours, and booking policies.`,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: "check_availability",
      title: `Check availability at ${who}`,
      description: `Checks whether ${who} can take a booking on a date, optionally for a given party size. Read-only; it does not reserve anything.`,
      inputSchema: {
        type: "object",
        properties: {
          date: { type: "string", pattern: DATE_PATTERN, description: "Date to check, YYYY-MM-DD, in the business's local time zone." },
          end_date: { type: "string", pattern: DATE_PATTERN, description: "Optional last date of a range, YYYY-MM-DD." },
          party_size: { type: "integer", minimum: 1, description: "Number of guests or attendees." },
          start_time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Optional start time, HH:MM, 24-hour." },
        },
        required: ["date"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
    },
  ];
  if (options.includeHoldRequests !== false) {
    tools.push({
      name: "request_booking_hold",
      title: `Request a hold at ${who}`,
      description: `Asks ${who} to hold a date. The hold is not a confirmation: it stays pending until the owner approves or declines it, and it expires if nobody acts. Retrying with the same details is safe and returns the same hold.`,
      inputSchema: {
        type: "object",
        properties: {
          date: { type: "string", pattern: DATE_PATTERN, description: "Date to hold, YYYY-MM-DD, in the business's local time zone." },
          party_size: { type: "integer", minimum: 1, description: "Number of guests or attendees." },
          start_time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Optional start time, HH:MM, 24-hour." },
          requester_name: { type: "string", minLength: 1, maxLength: 120, description: "Name of the person asking." },
          requester_contact: { type: "string", minLength: 3, maxLength: 200, description: "Email or phone the owner can reply to." },
          notes: { type: "string", maxLength: 1000, description: "Optional message for the owner." },
          idempotency_key: { type: "string", minLength: 1, maxLength: 200, description: "Optional key that makes retries safe. Derived from the request when omitted." },
        },
        required: ["date", "requester_contact"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, consequentialHint: true },
    });
  }
  tools.push({
    name: "get_hold_status",
    title: `Check a hold at ${who}`,
    description: `Returns the current state of a hold at ${who}: held, pending_owner_approval, approved, declined, expired, or cancelled.`,
    inputSchema: {
      type: "object",
      properties: {
        hold_id: { type: "string", pattern: "^hold_[a-z0-9-]+_\\d{4}-\\d{2}-\\d{2}_[0-9a-f]{12}$", description: "Hold ID returned by request_booking_hold." },
      },
      required: ["hold_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  });
  return tools;
}

/** Public business facts returned by get_business_info. */
export function businessInfo(truth: LocalBusinessTruth): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: truth.name ?? null,
    types: truth.types,
  };
  const address = formatAddress(truth);
  if (address) out["address"] = address;
  if (truth.geo) out["geo"] = truth.geo;
  if (truth.timezone) out["timezone"] = truth.timezone;
  if (truth.capacity !== undefined) out["capacity"] = truth.capacity;
  if (truth.priceRange) out["priceRange"] = truth.priceRange;
  if (truth.currenciesAccepted) out["currenciesAccepted"] = truth.currenciesAccepted;
  if (truth.offers.length) out["offers"] = truth.offers;
  if (truth.openingHours.length) out["openingHours"] = truth.openingHours;
  if (truth.openingHoursText.length) out["openingHoursText"] = truth.openingHoursText;
  if (truth.policies.length) out["policies"] = truth.policies;
  if (truth.telephone) out["telephone"] = truth.telephone;
  if (truth.email) out["email"] = truth.email;
  if (truth.url) out["url"] = truth.url;
  out["booking"] = {
    ...truth.endpoints,
    holdPolicy: "A hold is not a confirmation. It waits for the owner to approve or decline it.",
  };
  return out;
}

export interface ToolResult {
  ok: boolean;
  [key: string]: unknown;
}

export interface ToolHandlers {
  get_business_info?: (input: Record<string, unknown>) => unknown | Promise<unknown>;
  check_availability?: (input: { date: string; end_date?: string; party_size?: number; start_time?: string }) => unknown | Promise<unknown>;
  request_booking_hold?: (input: HoldRequestInput & { idempotency_key: string }) => unknown | Promise<unknown>;
  get_hold_status?: (input: { hold_id: string }) => unknown | Promise<unknown>;
}

export interface HoldRequestInput {
  date: string;
  party_size?: number;
  start_time?: string;
  requester_name?: string;
  requester_contact: string;
  notes?: string;
  idempotency_key?: string;
}

export interface RegisterOptions {
  truth: LocalBusinessTruth;
  /** Custom handlers. Missing handlers fall back to endpoints, then to an in-memory hold store. */
  handlers?: ToolHandlers;
  /** Store used by the default hold handlers. */
  store?: HoldStore;
  /** fetch implementation used to call published endpoints. Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** AbortSignal that unregisters all tools when aborted. */
  signal?: AbortSignal;
  /** Object to look for the WebMCP API on. Defaults to globalThis. */
  scope?: unknown;
  now?: () => Date;
}

export type WebMcpApi = "document.modelContext" | "navigator.modelContext" | "window.toolManager";

export interface RegistrationResult {
  supported: boolean;
  api: WebMcpApi | null;
  registered: LocalToolName[];
  errors: { name: string; message: string }[];
  /** Aborts the registration signal, which unregisters the tools in browsers that support it. */
  unregister: () => void;
}

interface Registrar {
  api: WebMcpApi;
  registerTool: (tool: unknown, options?: { signal?: AbortSignal }) => unknown;
  shape: "flat" | "nested";
}

function getProp(obj: unknown, key: string): unknown {
  if (obj && (typeof obj === "object" || typeof obj === "function")) {
    try {
      return (obj as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Finds a WebMCP registration API, preferring the shipping document.modelContext. */
export function findWebMcpRegistrar(scope: unknown = globalThis): Registrar | null {
  const candidates: { api: WebMcpApi; host: unknown; shape: "flat" | "nested" }[] = [
    { api: "document.modelContext", host: getProp(getProp(scope, "document"), "modelContext"), shape: "flat" },
    { api: "navigator.modelContext", host: getProp(getProp(scope, "navigator"), "modelContext"), shape: "flat" },
    { api: "window.toolManager", host: getProp(scope, "toolManager"), shape: "nested" },
  ];
  for (const c of candidates) {
    const fn = getProp(c.host, "registerTool");
    if (typeof fn === "function") {
      const host = c.host;
      return {
        api: c.api,
        shape: c.shape,
        registerTool: (tool, options) => (fn as (t: unknown, o?: unknown) => unknown).call(host, tool, options),
      };
    }
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateInput(def: WebMcpToolDefinition, input: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] } {
  const value = input === undefined || input === null ? {} : input;
  if (!isRecord(value)) return { ok: false, errors: ["Input must be an object."] };
  const schema = def.inputSchema as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  const props = schema.properties ?? {};
  const errors: string[] = [];
  for (const key of Object.keys(value)) {
    if (!(key in props)) errors.push(`Unknown field "${key}".`);
  }
  for (const key of schema.required ?? []) {
    if (value[key] === undefined || value[key] === null || value[key] === "") errors.push(`Missing required field "${key}".`);
  }
  for (const [key, spec] of Object.entries(props)) {
    const v = value[key];
    if (v === undefined || v === null) continue;
    if (spec["type"] === "string") {
      if (typeof v !== "string") errors.push(`"${key}" must be a string.`);
      else {
        if (typeof spec["pattern"] === "string" && !new RegExp(spec["pattern"]).test(v)) errors.push(`"${key}" does not match ${spec["pattern"]}.`);
        if (typeof spec["minLength"] === "number" && v.length < spec["minLength"]) errors.push(`"${key}" is too short.`);
        if (typeof spec["maxLength"] === "number" && v.length > spec["maxLength"]) errors.push(`"${key}" is too long.`);
      }
    } else if (spec["type"] === "integer") {
      if (typeof v !== "number" || !Number.isInteger(v)) errors.push(`"${key}" must be an integer.`);
      else if (typeof spec["minimum"] === "number" && v < spec["minimum"]) errors.push(`"${key}" must be at least ${spec["minimum"]}.`);
    }
  }
  for (const key of ["date", "end_date"]) {
    const v = value[key];
    if (typeof v === "string" && new RegExp(DATE_PATTERN).test(v) && !isIsoDate(v)) errors.push(`"${key}" is not a real calendar date.`);
  }
  if (typeof value["date"] === "string" && typeof value["end_date"] === "string" && value["end_date"] < value["date"]) {
    errors.push('"end_date" is earlier than "date".');
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

async function callEndpoint(fetchImpl: typeof fetch | undefined, url: string, init: RequestInit): Promise<unknown> {
  if (!fetchImpl) return { ok: false, error: "fetch_unavailable", message: "No fetch implementation is available to call the endpoint." };
  try {
    const res = await fetchImpl(url, { ...init, headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) } });
    const bodyText = await res.text();
    let body: unknown = bodyText;
    try {
      body = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      // keep text
    }
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    return { ok: false, error: "endpoint_unreachable", message: err instanceof Error ? err.message : String(err) };
  }
}

function publicHold(hold: HoldRecord, replayed?: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ok: true,
    hold_id: hold.id,
    state: hold.state,
    date: hold.date,
    expires_at: hold.expiresAt,
    confirmed: hold.state === "approved",
    message:
      hold.state === "approved"
        ? "The owner approved this hold."
        : hold.state === "pending_owner_approval" || hold.state === "held"
          ? "The hold is waiting for the owner. It is not confirmed yet."
          : `The hold is ${hold.state}.`,
  };
  if (hold.partySize !== undefined) out["party_size"] = hold.partySize;
  if (replayed !== undefined) out["replayed"] = replayed;
  return out;
}

/**
 * Registers the local-business tools with the browser's WebMCP API.
 * When no WebMCP API exists, it registers nothing and resolves with supported: false.
 */
export async function registerLocalBusinessTools(options: RegisterOptions): Promise<RegistrationResult> {
  const scope = options.scope ?? globalThis;
  const controller = new AbortController();
  if (options.signal) {
    if (options.signal.aborted) controller.abort(options.signal.reason);
    else options.signal.addEventListener("abort", () => controller.abort(options.signal?.reason), { once: true });
  }
  const result: RegistrationResult = {
    supported: false,
    api: null,
    registered: [],
    errors: [],
    unregister: () => controller.abort(),
  };
  const registrar = findWebMcpRegistrar(scope);
  if (!registrar) return result;
  result.supported = true;
  result.api = registrar.api;

  const truth = options.truth;
  const handlers = options.handlers ?? {};
  const store = options.store ?? new HoldStore(options.now ? { now: options.now } : {});
  const fetchImpl = options.fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
  const businessKey = truth.name ?? truth.url ?? truth.id ?? "business";

  const defaults: Required<ToolHandlers> = {
    get_business_info: () => ({ ok: true, business: businessInfo(truth) }),
    check_availability: async (input) => {
      if (truth.capacity !== undefined && input.party_size !== undefined && input.party_size > truth.capacity) {
        return { ok: true, date: input.date, available: false, reason: "party_size_exceeds_capacity", capacity: truth.capacity };
      }
      if (truth.endpoints.availability) {
        let url: URL;
        try {
          url = new URL(truth.endpoints.availability, truth.url ?? (typeof location !== "undefined" ? location.href : undefined));
        } catch {
          return { ok: false, error: "invalid_availability_endpoint", message: `Cannot resolve availability endpoint ${truth.endpoints.availability}.` };
        }
        url.searchParams.set("date", input.date);
        if (input.end_date) url.searchParams.set("end_date", input.end_date);
        if (input.party_size !== undefined) url.searchParams.set("party_size", String(input.party_size));
        return callEndpoint(fetchImpl, url.toString(), { method: "GET" });
      }
      return {
        ok: true,
        date: input.date,
        available: "unknown",
        message: "This page does not publish live availability. Ask for a hold and the owner will confirm.",
        ...(truth.openingHours.length ? { openingHours: truth.openingHours } : {}),
      };
    },
    request_booking_hold: async (input) => {
      if (truth.capacity !== undefined && input.party_size !== undefined && input.party_size > truth.capacity) {
        return { ok: false, error: "party_size_exceeds_capacity", capacity: truth.capacity };
      }
      if (truth.endpoints.booking && /^https?:/i.test(truth.endpoints.booking) && handlers.request_booking_hold === undefined && options.fetch !== undefined) {
        return callEndpoint(fetchImpl, truth.endpoints.booking, {
          method: "POST",
          body: JSON.stringify({ ...input, business: businessKey }),
        });
      }
      try {
        const created = store.create({
          business: businessKey,
          date: input.date,
          ...(input.party_size !== undefined ? { partySize: input.party_size } : {}),
          ...(input.start_time !== undefined ? { startTime: input.start_time } : {}),
          requester: input.requester_contact,
          idempotencyKey: input.idempotency_key,
        });
        let hold = created.hold;
        if (hold.state === "held") {
          hold = store.transition(hold.id, "request_approval", { actor: "requester" });
        }
        return publicHold(hold, created.replayed);
      } catch (err) {
        if (err instanceof HoldError) return { ok: false, error: err.code, message: err.message };
        throw err;
      }
    },
    get_hold_status: async (input) => {
      if (truth.endpoints.holdStatus && options.fetch !== undefined) {
        const url = truth.endpoints.holdStatus.replace(/\{hold_id\}|\{holdId\}/, encodeURIComponent(input.hold_id));
        return callEndpoint(fetchImpl, url, { method: "GET" });
      }
      if (!isHoldId(input.hold_id)) return { ok: false, error: "invalid_hold_id" };
      const hold = store.get(input.hold_id);
      if (!hold) return { ok: false, error: "not_found", hold_id: input.hold_id };
      return publicHold(hold);
    },
  };

  for (const def of createWebMcpTools(truth)) {
    const execute = async (rawInput: unknown) => {
      const checked = validateInput(def, rawInput);
      if (!checked.ok) return { ok: false, error: "invalid_input", details: checked.errors };
      const input = { ...checked.value };
      if (def.name === "request_booking_hold" && typeof input["idempotency_key"] !== "string") {
        input["idempotency_key"] = deriveIdempotencyKey({
          business: businessKey,
          date: String(input["date"]),
          ...(typeof input["party_size"] === "number" ? { partySize: input["party_size"] } : {}),
          ...(typeof input["start_time"] === "string" ? { startTime: input["start_time"] } : {}),
          ...(typeof input["requester_contact"] === "string" ? { requester: input["requester_contact"] } : {}),
        });
      }
      const custom = handlers[def.name] as ((i: unknown) => unknown) | undefined;
      const handler = custom ?? (defaults[def.name] as (i: unknown) => unknown);
      try {
        return await handler(input);
      } catch (err) {
        return { ok: false, error: "handler_failed", message: err instanceof Error ? err.message : String(err) };
      }
    };

    const tool =
      registrar.shape === "nested"
        ? {
            name: def.name,
            naturalLanguageProperties: {
              title: def.title,
              description: def.description,
              inputSchema: def.inputSchema,
              outputSchema: { type: "object" },
            },
            execute,
          }
        : {
            name: def.name,
            title: def.title,
            description: def.description,
            inputSchema: def.inputSchema,
            annotations: def.annotations,
            execute,
          };
    try {
      await registrar.registerTool(tool, { signal: controller.signal });
      result.registered.push(def.name);
    } catch (err) {
      result.errors.push({ name: def.name, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

export { HoldStateMachine };
