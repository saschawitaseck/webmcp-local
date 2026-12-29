/**
 * Deterministic state machine for asynchronous booking holds.
 *
 * A hold reserves a date or slot for a short time, but nothing is confirmed
 * until the owner approves it:
 *
 *   held -> pending_owner_approval -> approved | declined | expired
 *
 * A hold can also be cancelled by the requester while it is still open, and
 * an approved booking can be cancelled later.
 */

import { canonicalJson, isIsoDate, sha256Hex, slugify } from "./hash.js";

export type HoldState =
  | "held"
  | "pending_owner_approval"
  | "approved"
  | "declined"
  | "expired"
  | "cancelled";

export type HoldEvent =
  | "request_approval"
  | "approve"
  | "decline"
  | "cancel"
  | "expire";

export const HOLD_STATES: readonly HoldState[] = [
  "held",
  "pending_owner_approval",
  "approved",
  "declined",
  "expired",
  "cancelled",
];

export const TERMINAL_HOLD_STATES: readonly HoldState[] = ["declined", "expired", "cancelled"];

/** Allowed transitions: state -> event -> next state. */
export const HOLD_TRANSITIONS: Readonly<Record<HoldState, Readonly<Partial<Record<HoldEvent, HoldState>>>>> = {
  held: {
    request_approval: "pending_owner_approval",
    cancel: "cancelled",
    expire: "expired",
  },
  pending_owner_approval: {
    approve: "approved",
    decline: "declined",
    cancel: "cancelled",
    expire: "expired",
  },
  approved: {
    cancel: "cancelled",
  },
  declined: {},
  expired: {},
  cancelled: {},
};

export type HoldErrorCode =
  | "invalid_transition"
  | "hold_expired"
  | "invalid_input"
  | "idempotency_conflict"
  | "not_found";

export class HoldError extends Error {
  readonly code: HoldErrorCode;
  readonly state?: HoldState;
  readonly event?: HoldEvent;

  constructor(code: HoldErrorCode, message: string, details: { state?: HoldState; event?: HoldEvent } = {}) {
    super(message);
    this.name = "HoldError";
    this.code = code;
    if (details.state) this.state = details.state;
    if (details.event) this.event = details.event;
  }
}

export interface HoldHistoryEntry {
  from: HoldState | null;
  to: HoldState;
  event: HoldEvent | "create";
  /** ISO 8601 timestamp in UTC. */
  at: string;
  actor?: "requester" | "owner" | "system";
  note?: string;
}

export interface HoldRecord {
  id: string;
  businessSlug: string;
  /** The requested date, YYYY-MM-DD. */
  date: string;
  state: HoldState;
  partySize?: number;
  /** ISO 8601 UTC time the hold was created. */
  createdAt: string;
  /** ISO 8601 UTC time after which an open hold expires. */
  expiresAt: string;
  /** ISO 8601 UTC time of the last change. */
  updatedAt: string;
  idempotencyKey: string;
  /** Hash of the request fields, used to detect idempotency key reuse with different data. */
  requestFingerprint: string;
  history: HoldHistoryEntry[];
}

export interface HoldRequest {
  /** Business name or slug. */
  business: string;
  /** Requested date, YYYY-MM-DD. */
  date: string;
  partySize?: number;
  /** Optional requester reference (never required, never stored in the ID). */
  requester?: string;
  /** Optional caller-supplied idempotency key. Derived from the request when omitted. */
  idempotencyKey?: string;
  /** Optional start time, HH:MM, for businesses that book slots rather than days. */
  startTime?: string;
}

export interface CreateHoldOptions {
  /** Current time. Defaults to the system clock. */
  now?: Date | string | number;
  /** How long the hold stays open without owner action. Default 24 hours. */
  ttlMinutes?: number;
  /** Absolute expiry, overrides ttlMinutes. */
  expiresAt?: Date | string | number;
}

type Instant = Date | string | number;

function toMillis(value: Instant, label: string): number {
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new HoldError("invalid_input", `${label} is not a valid time: ${String(value)}`);
  return ms;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function normalizeRequest(req: HoldRequest): Required<Pick<HoldRequest, "business" | "date">> & HoldRequest & { businessSlug: string } {
  if (!req || typeof req !== "object") throw new HoldError("invalid_input", "A hold request object is required.");
  if (typeof req.business !== "string" || !req.business.trim()) {
    throw new HoldError("invalid_input", "business is required.");
  }
  if (!isIsoDate(req.date)) {
    throw new HoldError("invalid_input", `date must be a real calendar date in YYYY-MM-DD form, got ${JSON.stringify(req.date)}.`);
  }
  if (req.partySize !== undefined && (!Number.isInteger(req.partySize) || req.partySize < 1)) {
    throw new HoldError("invalid_input", "partySize must be a positive whole number.");
  }
  if (req.startTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(req.startTime)) {
    throw new HoldError("invalid_input", "startTime must be HH:MM in 24-hour form.");
  }
  if (req.idempotencyKey !== undefined && (typeof req.idempotencyKey !== "string" || !req.idempotencyKey.trim() || req.idempotencyKey.length > 200)) {
    throw new HoldError("invalid_input", "idempotencyKey must be a non-empty string of at most 200 characters.");
  }
  return { ...req, business: req.business.trim(), businessSlug: slugify(req.business) };
}

function fingerprint(req: ReturnType<typeof normalizeRequest>): string {
  return sha256Hex(
    canonicalJson({
      business: req.businessSlug,
      date: req.date,
      partySize: req.partySize,
      requester: req.requester?.trim().toLowerCase(),
      startTime: req.startTime,
    }),
  );
}

/**
 * Returns a deterministic idempotency key for a hold request. The same
 * request always produces the same key, so retries do not create second holds.
 */
export function deriveIdempotencyKey(request: HoldRequest): string {
  const req = normalizeRequest(request);
  if (req.idempotencyKey) return req.idempotencyKey.trim();
  return `idem_${req.businessSlug}_${req.date}_${fingerprint(req).slice(0, 16)}`;
}

/**
 * Builds the deterministic hold ID: hold_<slug>_<date>_<hash>.
 * The hash covers the business, date, and idempotency key.
 */
export function createHoldId(request: HoldRequest): string {
  const req = normalizeRequest(request);
  const key = deriveIdempotencyKey(req);
  const hash = sha256Hex(canonicalJson({ business: req.businessSlug, date: req.date, key })).slice(0, 12);
  return `hold_${req.businessSlug}_${req.date}_${hash}`;
}

const HOLD_ID_RE = /^hold_[a-z0-9-]+_\d{4}-\d{2}-\d{2}_[0-9a-f]{12}$/;

export function isHoldId(value: unknown): value is string {
  return typeof value === "string" && HOLD_ID_RE.test(value);
}

function clone(record: HoldRecord): HoldRecord {
  return { ...record, history: record.history.map((h) => ({ ...h })) };
}

function isOpen(state: HoldState): boolean {
  return state === "held" || state === "pending_owner_approval";
}

/** Pure operations on hold records. */
export const HoldStateMachine: {
  readonly states: readonly HoldState[];
  readonly transitions: Readonly<Record<HoldState, Readonly<Partial<Record<HoldEvent, HoldState>>>>>;
  /** Creates a new hold in state "held". */
  readonly create: (request: HoldRequest, options?: CreateHoldOptions) => HoldRecord;
  /** True when an open hold's deadline has passed at the given time. */
  readonly isDue: (record: HoldRecord, now?: Instant) => boolean;
  /** Returns the events allowed from the record's current state, ignoring deadlines. */
  readonly allowedEvents: (record: HoldRecord) => HoldEvent[];
  readonly canTransition: (record: HoldRecord, event: HoldEvent, now?: Instant) => boolean;
  /**
   * Applies an event and returns a new record. Throws HoldError for illegal
   * transitions. If the deadline has passed, only "expire" is accepted; any
   * other event fails with code "hold_expired".
   */
  readonly transition: (
    record: HoldRecord,
    event: HoldEvent,
    options?: { now?: Instant; actor?: HoldHistoryEntry["actor"]; note?: string },
  ) => HoldRecord;
  /** Moves an open hold to "expired" if its deadline has passed; otherwise returns a copy unchanged. */
  readonly expireIfDue: (record: HoldRecord, now?: Instant) => HoldRecord;
  readonly isTerminal: (record: HoldRecord) => boolean;
} = {
  states: HOLD_STATES,
  transitions: HOLD_TRANSITIONS,

  /** Creates a new hold in state "held". */
  create(request: HoldRequest, options: CreateHoldOptions = {}): HoldRecord {
    const req = normalizeRequest(request);
    const nowMs = toMillis(options.now ?? Date.now(), "now");
    let expiresMs: number;
    if (options.expiresAt !== undefined) {
      expiresMs = toMillis(options.expiresAt, "expiresAt");
    } else {
      const ttl = options.ttlMinutes ?? 24 * 60;
      if (!Number.isFinite(ttl) || ttl <= 0) throw new HoldError("invalid_input", "ttlMinutes must be a positive number.");
      expiresMs = nowMs + Math.round(ttl * 60_000);
    }
    if (expiresMs <= nowMs) throw new HoldError("invalid_input", "expiresAt must be later than the creation time.");
    const key = deriveIdempotencyKey(req);
    const record: HoldRecord = {
      id: createHoldId(req),
      businessSlug: req.businessSlug,
      date: req.date,
      state: "held",
      createdAt: iso(nowMs),
      expiresAt: iso(expiresMs),
      updatedAt: iso(nowMs),
      idempotencyKey: key,
      requestFingerprint: fingerprint(req),
      history: [{ from: null, to: "held", event: "create", at: iso(nowMs), actor: "requester" }],
    };
    if (req.partySize !== undefined) record.partySize = req.partySize;
    return record;
  },

  /** True when an open hold's deadline has passed at the given time. */
  isDue(record: HoldRecord, now: Instant = Date.now()): boolean {
    return isOpen(record.state) && toMillis(now, "now") >= Date.parse(record.expiresAt);
  },

  /** Returns the events allowed from the record's current state, ignoring deadlines. */
  allowedEvents(record: HoldRecord): HoldEvent[] {
    return Object.keys(HOLD_TRANSITIONS[record.state]) as HoldEvent[];
  },

  canTransition(record: HoldRecord, event: HoldEvent, now: Instant = Date.now()): boolean {
    if (!(event in HOLD_TRANSITIONS[record.state])) return false;
    if (event !== "expire" && HoldStateMachine.isDue(record, now)) return false;
    if (event === "expire" && !HoldStateMachine.isDue(record, now)) return false;
    return true;
  },

  /**
   * Applies an event and returns a new record. Throws HoldError for illegal
   * transitions. If the deadline has passed, only "expire" is accepted; any
   * other event fails with code "hold_expired".
   */
  transition(
    record: HoldRecord,
    event: HoldEvent,
    options: { now?: Instant; actor?: HoldHistoryEntry["actor"]; note?: string } = {},
  ): HoldRecord {
    const nowMs = toMillis(options.now ?? Date.now(), "now");
    if (nowMs < Date.parse(record.updatedAt)) {
      throw new HoldError("invalid_input", "Event time is earlier than the last change to this hold.");
    }
    const next = HOLD_TRANSITIONS[record.state]?.[event];
    if (!next) {
      throw new HoldError(
        "invalid_transition",
        `Cannot ${event} a hold in state "${record.state}".`,
        { state: record.state, event },
      );
    }
    const due = HoldStateMachine.isDue(record, nowMs);
    if (event === "expire" && !due) {
      throw new HoldError("invalid_transition", `Hold ${record.id} has not reached its deadline ${record.expiresAt}.`, {
        state: record.state,
        event,
      });
    }
    if (event !== "expire" && due) {
      throw new HoldError("hold_expired", `Hold ${record.id} passed its deadline ${record.expiresAt}; expire it first.`, {
        state: record.state,
        event,
      });
    }
    const out = clone(record);
    out.state = next;
    out.updatedAt = iso(nowMs);
    const entry: HoldHistoryEntry = { from: record.state, to: next, event, at: iso(nowMs) };
    const actor = options.actor ?? (event === "expire" ? "system" : event === "approve" || event === "decline" ? "owner" : "requester");
    entry.actor = actor;
    if (options.note) entry.note = options.note;
    out.history.push(entry);
    return out;
  },

  /** Moves an open hold to "expired" if its deadline has passed; otherwise returns a copy unchanged. */
  expireIfDue(record: HoldRecord, now: Instant = Date.now()): HoldRecord {
    if (!HoldStateMachine.isDue(record, now)) return clone(record);
    return HoldStateMachine.transition(record, "expire", { now });
  },

  isTerminal(record: HoldRecord): boolean {
    return TERMINAL_HOLD_STATES.includes(record.state);
  },
} as const;

export interface HoldStoreOptions {
  ttlMinutes?: number;
  now?: () => Instant;
}

export interface CreateHoldResult {
  hold: HoldRecord;
  /** True when an earlier request with the same idempotency key was returned. */
  replayed: boolean;
}

/**
 * In-memory collection of holds with idempotent creation.
 * Useful for demos, tests, and browser pages that keep holds client-side.
 */
export class HoldStore {
  private readonly holds = new Map<string, HoldRecord>();
  private readonly byKey = new Map<string, string>();
  private readonly ttlMinutes: number | undefined;
  private readonly clock: () => Instant;

  constructor(options: HoldStoreOptions = {}) {
    this.ttlMinutes = options.ttlMinutes;
    this.clock = options.now ?? (() => Date.now());
  }

  create(request: HoldRequest, options: CreateHoldOptions = {}): CreateHoldResult {
    const req = normalizeRequest(request);
    const key = `${req.businessSlug}|${deriveIdempotencyKey(req)}`;
    const fp = fingerprint(req);
    const existingId = this.byKey.get(key);
    if (existingId) {
      const existing = this.refresh(existingId);
      if (existing.requestFingerprint !== fp) {
        throw new HoldError("idempotency_conflict", `Idempotency key ${deriveIdempotencyKey(req)} was already used for a different request.`);
      }
      return { hold: existing, replayed: true };
    }
    const createOptions: CreateHoldOptions = { now: options.now ?? this.clock() };
    if (options.expiresAt !== undefined) createOptions.expiresAt = options.expiresAt;
    const ttl = options.ttlMinutes ?? this.ttlMinutes;
    if (ttl !== undefined) createOptions.ttlMinutes = ttl;
    const hold = HoldStateMachine.create(req, createOptions);
    this.holds.set(hold.id, hold);
    this.byKey.set(key, hold.id);
    return { hold: clone(hold), replayed: false };
  }

  get(id: string): HoldRecord | undefined {
    if (!this.holds.has(id)) return undefined;
    return this.refresh(id);
  }

  transition(id: string, event: HoldEvent, options: { now?: Instant; actor?: HoldHistoryEntry["actor"]; note?: string } = {}): HoldRecord {
    const current = this.holds.get(id);
    if (!current) throw new HoldError("not_found", `No hold with id ${id}.`);
    const now = options.now ?? this.clock();
    const refreshed = HoldStateMachine.expireIfDue(current, now);
    this.holds.set(id, refreshed);
    const next = HoldStateMachine.transition(refreshed, event, { ...options, now });
    this.holds.set(id, next);
    return clone(next);
  }

  list(): HoldRecord[] {
    return [...this.holds.keys()].map((id) => this.refresh(id));
  }

  private refresh(id: string): HoldRecord {
    const current = this.holds.get(id)!;
    const refreshed = HoldStateMachine.expireIfDue(current, this.clock());
    this.holds.set(id, refreshed);
    return clone(refreshed);
  }
}
