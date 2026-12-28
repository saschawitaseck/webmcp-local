import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createWebMcpTools, extractLocalTruth, HoldStore, registerLocalBusinessTools } from "../src/index.js";

const cedar = readFileSync(new URL("../examples/cedar-creek-barn.html", import.meta.url), "utf8");
const venue = extractLocalTruth(cedar).businesses[0]!;

type Exec = (input: unknown) => Promise<Record<string, unknown>>;

function fakeModelContext() {
  const tools = new Map<string, { def: Record<string, unknown>; signal?: AbortSignal }>();
  return {
    tools,
    modelContext: {
      registerTool: async (def: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
        if (tools.has(def["name"] as string)) throw new Error("duplicate tool");
        tools.set(def["name"] as string, { def, signal: opts?.signal });
        opts?.signal?.addEventListener("abort", () => tools.delete(def["name"] as string));
      },
    },
  };
}

describe("createWebMcpTools", () => {
  it("defines four tools with strict schemas and read-only hints", () => {
    const tools = createWebMcpTools(venue);
    expect(tools.map((t) => t.name)).toEqual(["get_business_info", "check_availability", "request_booking_hold", "get_hold_status"]);
    expect(tools.map((t) => t.annotations.readOnlyHint)).toEqual([true, true, false, true]);
    for (const t of tools) {
      expect(t.inputSchema["type"]).toBe("object");
      expect(t.inputSchema["additionalProperties"]).toBe(false);
      expect(t.description).toContain("Cedar Creek Barn");
    }
    expect(tools[2]!.inputSchema["required"]).toEqual(["date", "requester_contact"]);
    expect(tools[2]!.annotations.consequentialHint).toBe(true);
  });

  it("can leave out hold requests", () => {
    expect(createWebMcpTools(venue, { includeHoldRequests: false }).map((t) => t.name)).toEqual([
      "get_business_info",
      "check_availability",
      "get_hold_status",
    ]);
  });
});

describe("registerLocalBusinessTools", () => {
  it("is a no-op when WebMCP is not supported", async () => {
    const r = await registerLocalBusinessTools({ truth: venue, scope: {} });
    expect(r.supported).toBe(false);
    expect(r.api).toBeNull();
    expect(r.registered).toEqual([]);
  });

  it("registers on document.modelContext with the flat tool shape", async () => {
    const fake = fakeModelContext();
    const r = await registerLocalBusinessTools({ truth: venue, scope: { document: { modelContext: fake.modelContext } } });
    expect(r.supported).toBe(true);
    expect(r.api).toBe("document.modelContext");
    expect(r.registered).toHaveLength(4);
    const hold = fake.tools.get("request_booking_hold")!.def;
    expect(hold["annotations"]).toEqual({ readOnlyHint: false, consequentialHint: true });
    expect(typeof hold["execute"]).toBe("function");
    r.unregister();
    expect(fake.tools.size).toBe(0);
  });

  it("registers on navigator.modelContext", async () => {
    const fake = fakeModelContext();
    const r = await registerLocalBusinessTools({ truth: venue, scope: { navigator: { modelContext: fake.modelContext } } });
    expect(r.api).toBe("navigator.modelContext");
    expect(r.registered).toHaveLength(4);
  });

  it("registers on window.toolManager with naturalLanguageProperties", async () => {
    const fake = fakeModelContext();
    const r = await registerLocalBusinessTools({ truth: venue, scope: { toolManager: fake.modelContext } });
    expect(r.api).toBe("window.toolManager");
    const def = fake.tools.get("get_business_info")!.def;
    expect(def["naturalLanguageProperties"]).toMatchObject({ description: expect.stringContaining("Cedar Creek Barn") });
    expect(def["description"]).toBeUndefined();
  });

  it("records registration errors without throwing", async () => {
    const scope = { document: { modelContext: { registerTool: async () => { throw new Error("denied"); } } } };
    const r = await registerLocalBusinessTools({ truth: venue, scope });
    expect(r.registered).toEqual([]);
    expect(r.errors).toHaveLength(4);
    expect(r.errors[0]!.message).toBe("denied");
  });

  it("answers business info, availability, holds, and hold status", async () => {
    const fake = fakeModelContext();
    const store = new HoldStore({ now: () => "2027-01-10T10:00:00Z" });
    await registerLocalBusinessTools({ truth: venue, scope: { document: { modelContext: fake.modelContext } }, store, now: () => new Date("2027-01-10T10:00:00Z") });
    const call = (name: string) => fake.tools.get(name)!.def["execute"] as Exec;

    const info = await call("get_business_info")({});
    expect(info["ok"]).toBe(true);
    expect((info["business"] as Record<string, unknown>)["capacity"]).toBe(180);

    const tooBig = await call("check_availability")({ date: "2027-06-12", party_size: 500 });
    expect(tooBig["available"]).toBe(false);
    // The example publishes an availability endpoint on a reserved domain, so the lookup cannot succeed here.
    const looked = await call("check_availability")({ date: "2027-06-12" });
    expect(looked["ok"]).toBe(false);
    expect(looked["error"]).toBe("endpoint_unreachable");

    const bad = await call("check_availability")({ date: "June 12" });
    expect(bad["error"]).toBe("invalid_input");
    const extra = await call("get_business_info")({ surprise: 1 });
    expect(extra["error"]).toBe("invalid_input");

    const holdInput = { date: "2027-06-12", party_size: 120, requester_contact: "alex@example.com" };
    const first = await call("request_booking_hold")(holdInput);
    expect(first["ok"]).toBe(true);
    expect(first["state"]).toBe("pending_owner_approval");
    expect(first["confirmed"]).toBe(false);
    expect(first["hold_id"]).toMatch(/^hold_cedar-creek-barn_2027-06-12_[0-9a-f]{12}$/);

    const retry = await call("request_booking_hold")({ ...holdInput });
    expect(retry["hold_id"]).toBe(first["hold_id"]);
    expect(retry["replayed"]).toBe(true);
    expect(store.list()).toHaveLength(1);

    const status = await call("get_hold_status")({ hold_id: first["hold_id"] });
    expect(status["state"]).toBe("pending_owner_approval");
    const missing = await call("get_hold_status")({ hold_id: "hold_x_2027-06-12_000000000000" });
    expect(missing["error"]).toBe("not_found");

    const noContact = await call("request_booking_hold")({ date: "2027-06-12" });
    expect(noContact["error"]).toBe("invalid_input");
  });

  it("uses custom handlers", async () => {
    const fake = fakeModelContext();
    await registerLocalBusinessTools({
      truth: venue,
      scope: { document: { modelContext: fake.modelContext } },
      handlers: { check_availability: ({ date }) => ({ ok: true, date, available: true }) },
    });
    const res = await (fake.tools.get("check_availability")!.def["execute"] as Exec)({ date: "2027-06-12" });
    expect(res["available"]).toBe(true);
  });

  it("answers unknown when no availability endpoint is published", async () => {
    const fake = fakeModelContext();
    await registerLocalBusinessTools({ truth: { ...venue, endpoints: { booking: venue.endpoints.booking } }, scope: { document: { modelContext: fake.modelContext } } });
    const res = await (fake.tools.get("check_availability")!.def["execute"] as Exec)({ date: "2027-06-12" });
    expect(res["available"]).toBe("unknown");
  });

  it("calls a published availability endpoint", async () => {
    const fake = fakeModelContext();
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return new Response(JSON.stringify({ available: true }), { status: 200 });
    }) as typeof fetch;
    await registerLocalBusinessTools({ truth: venue, scope: { document: { modelContext: fake.modelContext } }, fetch: fetchImpl });
    const res = await (fake.tools.get("check_availability")!.def["execute"] as Exec)({ date: "2027-06-12", party_size: 50 });
    expect(res["ok"]).toBe(true);
    expect(seen[0]).toBe("https://cedarcreekbarn.example/api/availability?date=2027-06-12&party_size=50");
  });
});

describe("tool input validation", () => {
  it("rejects impossible dates and reversed ranges", async () => {
    const tools = new Map<string, Record<string, unknown>>();
    const mc = { registerTool: async (d: Record<string, unknown>) => void tools.set(d["name"] as string, d) };
    await registerLocalBusinessTools({ truth: venue, scope: { document: { modelContext: mc } } });
    const check = tools.get("check_availability")!["execute"] as Exec;
    expect((await check({ date: "2027-02-30" }))["error"]).toBe("invalid_input");
    expect((await check({ date: "2027-06-12", end_date: "2027-06-01" }))["error"]).toBe("invalid_input");
    const hold = tools.get("request_booking_hold")!["execute"] as Exec;
    expect((await hold({ date: "2027-13-01", requester_contact: "alex@example.com" }))["error"]).toBe("invalid_input");
  });
});
