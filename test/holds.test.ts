import { describe, expect, it } from "vitest";
import { createHoldId, deriveIdempotencyKey, HoldError, HoldStateMachine, HoldStore, isHoldId } from "../src/index.js";

const T0 = "2027-01-10T10:00:00.000Z";
const req = { business: "Cedar Creek Barn", date: "2027-06-12", partySize: 120, requester: "alex@example.com" };

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof HoldError) return e.code;
    throw e;
  }
  return "no error";
}

describe("hold IDs and idempotency keys", () => {
  it("builds deterministic IDs in the form hold_<slug>_<date>_<hash>", () => {
    const id = createHoldId(req);
    expect(id).toMatch(/^hold_cedar-creek-barn_2027-06-12_[0-9a-f]{12}$/);
    expect(isHoldId(id)).toBe(true);
    expect(createHoldId({ ...req })).toBe(id);
    expect(createHoldId({ ...req, partySize: 80 })).not.toBe(id);
    expect(createHoldId({ ...req, idempotencyKey: "client-key-1" })).not.toBe(id);
  });

  it("derives the same idempotency key for the same request", () => {
    expect(deriveIdempotencyKey(req)).toBe(deriveIdempotencyKey({ ...req, requester: "ALEX@example.com " }));
    expect(deriveIdempotencyKey({ ...req, idempotencyKey: "abc" })).toBe("abc");
  });

  it("rejects impossible dates and bad input", () => {
    expect(code(() => createHoldId({ business: "X", date: "2027-02-30" }))).toBe("invalid_input");
    expect(code(() => createHoldId({ business: "X", date: "12/06/2027" }))).toBe("invalid_input");
    expect(code(() => createHoldId({ business: "", date: "2027-06-12" }))).toBe("invalid_input");
    expect(code(() => createHoldId({ business: "X", date: "2027-06-12", partySize: 0 }))).toBe("invalid_input");
  });
});

describe("HoldStateMachine", () => {
  it("creates a hold in state held with a deadline", () => {
    const h = HoldStateMachine.create(req, { now: T0, ttlMinutes: 60 });
    expect(h.state).toBe("held");
    expect(h.expiresAt).toBe("2027-01-10T11:00:00.000Z");
    expect(h.history).toHaveLength(1);
    expect(h.partySize).toBe(120);
  });

  it("follows held -> pending_owner_approval -> approved", () => {
    let h = HoldStateMachine.create(req, { now: T0 });
    h = HoldStateMachine.transition(h, "request_approval", { now: "2027-01-10T10:05:00Z" });
    expect(h.state).toBe("pending_owner_approval");
    h = HoldStateMachine.transition(h, "approve", { now: "2027-01-10T12:00:00Z" });
    expect(h.state).toBe("approved");
    expect(h.history.map((e) => e.to)).toEqual(["held", "pending_owner_approval", "approved"]);
    expect(h.history[2]!.actor).toBe("owner");
  });

  it("follows pending_owner_approval -> declined", () => {
    let h = HoldStateMachine.create(req, { now: T0 });
    h = HoldStateMachine.transition(h, "request_approval", { now: T0 });
    h = HoldStateMachine.transition(h, "decline", { now: T0, note: "Date already booked" });
    expect(h.state).toBe("declined");
    expect(HoldStateMachine.isTerminal(h)).toBe(true);
  });

  it("allows cancellation from held, pending, and approved", () => {
    const held = HoldStateMachine.create(req, { now: T0 });
    expect(HoldStateMachine.transition(held, "cancel", { now: T0 }).state).toBe("cancelled");
    const pending = HoldStateMachine.transition(held, "request_approval", { now: T0 });
    expect(HoldStateMachine.transition(pending, "cancel", { now: T0 }).state).toBe("cancelled");
    const approved = HoldStateMachine.transition(pending, "approve", { now: T0 });
    expect(HoldStateMachine.transition(approved, "cancel", { now: T0 }).state).toBe("cancelled");
  });

  it("rejects illegal transitions", () => {
    const held = HoldStateMachine.create(req, { now: T0 });
    expect(code(() => HoldStateMachine.transition(held, "approve", { now: T0 }))).toBe("invalid_transition");
    expect(code(() => HoldStateMachine.transition(held, "decline", { now: T0 }))).toBe("invalid_transition");
    const approved = HoldStateMachine.transition(HoldStateMachine.transition(held, "request_approval", { now: T0 }), "approve", { now: T0 });
    expect(code(() => HoldStateMachine.transition(approved, "approve", { now: T0 }))).toBe("invalid_transition");
    expect(code(() => HoldStateMachine.transition(approved, "expire", { now: "2028-01-01T00:00:00Z" }))).toBe("invalid_transition");
    const cancelled = HoldStateMachine.transition(held, "cancel", { now: T0 });
    expect(code(() => HoldStateMachine.transition(cancelled, "request_approval", { now: T0 }))).toBe("invalid_transition");
    expect(HoldStateMachine.allowedEvents(cancelled)).toEqual([]);
  });

  it("does not mutate the input record", () => {
    const held = HoldStateMachine.create(req, { now: T0 });
    const snapshot = JSON.stringify(held);
    HoldStateMachine.transition(held, "request_approval", { now: T0 });
    expect(JSON.stringify(held)).toBe(snapshot);
  });

  it("expires open holds at the deadline, inclusive", () => {
    const h = HoldStateMachine.create(req, { now: T0, ttlMinutes: 30 });
    expect(HoldStateMachine.isDue(h, "2027-01-10T10:29:59.999Z")).toBe(false);
    expect(HoldStateMachine.expireIfDue(h, "2027-01-10T10:29:59.999Z").state).toBe("held");
    expect(HoldStateMachine.isDue(h, "2027-01-10T10:30:00.000Z")).toBe(true);
    const expired = HoldStateMachine.expireIfDue(h, "2027-01-10T10:30:00.000Z");
    expect(expired.state).toBe("expired");
    expect(expired.history.at(-1)!.actor).toBe("system");
  });

  it("expires pending holds too, but never approved ones", () => {
    let h = HoldStateMachine.create(req, { now: T0, ttlMinutes: 30 });
    h = HoldStateMachine.transition(h, "request_approval", { now: T0 });
    expect(HoldStateMachine.expireIfDue(h, "2027-01-11T00:00:00Z").state).toBe("expired");
    const approved = HoldStateMachine.transition(h, "approve", { now: "2027-01-10T10:10:00Z" });
    expect(HoldStateMachine.expireIfDue(approved, "2027-01-11T00:00:00Z").state).toBe("approved");
  });

  it("refuses to expire before the deadline and refuses late approvals", () => {
    const h = HoldStateMachine.create(req, { now: T0, ttlMinutes: 30 });
    expect(code(() => HoldStateMachine.transition(h, "expire", { now: "2027-01-10T10:10:00Z" }))).toBe("invalid_transition");
    const pending = HoldStateMachine.transition(h, "request_approval", { now: T0 });
    expect(code(() => HoldStateMachine.transition(pending, "approve", { now: "2027-01-10T10:30:00Z" }))).toBe("hold_expired");
    expect(HoldStateMachine.canTransition(pending, "approve", "2027-01-10T10:30:00Z")).toBe(false);
    expect(HoldStateMachine.canTransition(pending, "expire", "2027-01-10T10:30:00Z")).toBe(true);
  });

  it("rejects events timestamped before the last change and invalid deadlines", () => {
    const h = HoldStateMachine.create(req, { now: T0 });
    expect(code(() => HoldStateMachine.transition(h, "cancel", { now: "2027-01-10T09:00:00Z" }))).toBe("invalid_input");
    expect(code(() => HoldStateMachine.create(req, { now: T0, expiresAt: "2027-01-10T09:00:00Z" }))).toBe("invalid_input");
    expect(code(() => HoldStateMachine.create(req, { now: T0, ttlMinutes: 0 }))).toBe("invalid_input");
    expect(code(() => HoldStateMachine.create(req, { now: "not a time" }))).toBe("invalid_input");
  });
});

describe("HoldStore", () => {
  it("returns the same hold for a retried request", () => {
    let now = Date.parse(T0);
    const store = new HoldStore({ now: () => now });
    const first = store.create(req);
    now += 1000;
    const retry = store.create({ ...req });
    expect(first.replayed).toBe(false);
    expect(retry.replayed).toBe(true);
    expect(retry.hold.id).toBe(first.hold.id);
    expect(store.list()).toHaveLength(1);
  });

  it("detects idempotency key reuse with different details", () => {
    const store = new HoldStore({ now: () => T0 });
    store.create({ ...req, idempotencyKey: "k1" });
    expect(code(() => store.create({ ...req, partySize: 20, idempotencyKey: "k1" }))).toBe("idempotency_conflict");
  });

  it("expires holds lazily when read", () => {
    let now = Date.parse(T0);
    const store = new HoldStore({ now: () => now, ttlMinutes: 10 });
    const { hold } = store.create(req);
    store.transition(hold.id, "request_approval");
    now += 11 * 60_000;
    expect(store.get(hold.id)!.state).toBe("expired");
    expect(code(() => store.transition(hold.id, "approve"))).toBe("invalid_transition");
    expect(store.get("hold_missing_2027-01-01_000000000000")).toBeUndefined();
  });
});
