# webmcp-local

[![CI](https://github.com/saschawitaseck/webmcp-local/actions/workflows/ci.yml/badge.svg)](https://github.com/saschawitaseck/webmcp-local/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](./package.json)

Open helpers that let a local business website describe itself to booking agents and take booking requests that the owner approves. It reads the schema.org JSON-LD a page already publishes, checks whether an agent could actually book from it, writes a `/llms.txt`, generates [W3C WebMCP](https://github.com/webmachinelearning/webmcp) tools, and models the hold lifecycle where nothing is confirmed until the owner says yes.

It works for any local business that takes bookings: event and wedding venues, salons, studios, clinics, restaurants, and rentals. The examples start with event venues. Zero runtime dependencies, ESM and CommonJS, works in Node 20+ and in the browser.

## Install

Install from the [GitHub release](https://github.com/saschawitaseck/webmcp-local/releases/tag/v0.1.0). Needs Node.js 20 or later.

```sh
npm install https://github.com/saschawitaseck/webmcp-local/releases/download/v0.1.0/webmcp-local-0.1.0.tgz
./node_modules/.bin/webmcp-local validate node_modules/webmcp-local/examples/cedar-creek-barn.html
./node_modules/.bin/webmcp-local llms-txt node_modules/webmcp-local/examples/cedar-creek-barn.html
./node_modules/.bin/webmcp-local tools node_modules/webmcp-local/examples/cedar-creek-barn.html
```

The example page is inside the release, so you do not need a clone. `validate` should print `PASS` and `Score: 100/100` for Cedar Creek Barn. `llms-txt` prints the `/llms.txt` it would write, and `tools` prints the WebMCP tool list. I ran these three commands from a fresh install of the v0.1.0 release on 29 Dec 2026.

To run it without a permanent install, use your own HTML file:

```sh
npx --yes --package https://github.com/saschawitaseck/webmcp-local/releases/download/v0.1.0/webmcp-local-0.1.0.tgz webmcp-local validate page.html
```

The same release includes `SHA256SUMS` to check the downloaded package.

### A salon example

The repository also has a salon page, [examples/juniper-lane-salon.html](examples/juniper-lane-salon.html), with `HairSalon` JSON-LD for a fictional salon in Austin, TX. It is newer than the v0.1.0 release, so run it from a checkout:

```sh
git clone https://github.com/saschawitaseck/webmcp-local && cd webmcp-local
npm ci && npm run build
node bin/webmcp-local.js validate examples/juniper-lane-salon.html
```

It prints `PASS` and `Score: 90/100`, with one warning, `missing_capacity`: a salon page does not publish `maximumAttendeeCapacity`, and the score counts that field for every business type.

Or run it from source:

```sh
git clone https://github.com/saschawitaseck/webmcp-local && cd webmcp-local
npm ci
npm run build
node bin/webmcp-local.js validate examples/cedar-creek-barn.html
```

To use the library from [JSR](https://jsr.io/@saschawitaseck/webmcp-local), run `npx jsr add @saschawitaseck/webmcp-local`.

## CLI

```sh
webmcp-local validate <html-file> [--json] [--min-score <n>]
webmcp-local llms-txt <html-file> [--base-url <url>] [--business <n>] [--check]
webmcp-local tools <html-file> [--business <n>]
webmcp-local extract <html-file> [--business <n>]
```

Use `-` as the file to read HTML from stdin.

```text
$ webmcp-local validate examples/harborview-conservatory.html
FAIL  examples/harborview-conservatory.html
Score: 42/100   Businesses: 2   JSON-LD blocks: 2
  #0 Harborview Conservatory [EventVenue, CivicStructure] score 45/100 ok
  #1 Quayside Kitchen [Restaurant] score 39/100 ok

Errors (1):
  - [jsonld_parse_error] JSON-LD block 2 is not valid JSON: ...
      fix: Check for trailing commas, unquoted keys, comments, or unescaped quotes inside strings.

Warnings (9):
  - [missing_timezone] No time zone is published, so agents cannot tell which local time a date or slot refers to. (business[0].timezone)
      fix: Add an additionalProperty named "timezone" with an IANA value, e.g. "America/Los_Angeles".
  ...
```

Exit codes: `0` success, `1` validation failed, `2` usage error or unreadable file.

## Library

### Read and validate local-business facts

```ts
import { extractLocalTruth, validateLocalTruth } from "webmcp-local";

const html = await (await fetch("https://cedarcreekbarn.example/")).text();

const { businesses } = extractLocalTruth(html);
console.log(businesses[0].name, businesses[0].timezone, businesses[0].capacity);

const report = validateLocalTruth(html);
console.log(report.ok, report.score); // true, 100 for the example venue
for (const w of report.warnings) console.log(w.code, w.message, w.fix);
```

`extractLocalTruth` handles single objects, top-level arrays, `@graph`, `@id` references (including circular ones), type arrays, `schema:` prefixes and full IRIs, HTML comments and CDATA wrappers, and nested `Place`, `PostalAddress`, `Offer`, `AggregateOffer`, `OpeningHoursSpecification`, and `potentialAction` targets. A malformed block is reported, and the other blocks are still read.

`validateLocalTruth` checks the fields a booking agent needs and returns `errors`, `warnings`, `info`, and a `score` from 0 to 100:

| Field | Source in JSON-LD | If missing |
| --- | --- | --- |
| Name | `name` | error |
| Address or geo | `address`, `location.address`, `geo` | error |
| Time zone | `timezone`, or `additionalProperty` named `timezone` | warning |
| Capacity | `maximumAttendeeCapacity`, `maximumOccupancy`, `occupancy` | warning |
| Pricing and currency | `priceRange`, `offers`, `priceSpecification`, `currenciesAccepted` | warning |
| Policies | `additionalProperty`, `termsOfService`, `petsAllowed` | warning |
| Booking endpoint | `potentialAction` (`ReserveAction` and similar), `bookingUrl`, `acceptsReservations` | warning |
| Availability endpoint | `additionalProperty` named `availabilityEndpoint`, availability actions | note |

The score is a weighted sum: name 20, address 15, time zone 10, capacity 10, pricing and currency 15, policies 10, booking and availability endpoints 15, website and opening hours 5.

### Generate and check /llms.txt

```ts
import { generateLlmsTxt, validateLlmsTxt } from "webmcp-local";

const txt = generateLlmsTxt(businesses[0]);
const check = validateLlmsTxt(txt);
console.log(check.ok, check.warnings);
```

The generated file follows the [llms.txt proposal](https://llmstxt.org/): an H1 with the business name, a summary blockquote, a `Base URL:` line, fact lines (address, time zone, capacity, pricing, currency, hours), a `## Booking` section with the availability and hold links and the hold policy, a `## WebMCP tools` section, `## Policies`, and `## Optional`.

`validateLlmsTxt` reports structural errors (missing or duplicate H1, content before the title, broken or malformed links, invalid `Base URL:`) and warnings for missing booking metadata (no booking section, no statement that holds wait for owner approval, no time zone or address).

### WebMCP tools

```ts
import { createWebMcpTools, registerLocalBusinessTools } from "webmcp-local";

const tools = createWebMcpTools(businesses[0]);
// [
//   { name: "get_business_info",     annotations: { readOnlyHint: true } },
//   { name: "check_availability",    annotations: { readOnlyHint: true } },
//   { name: "request_booking_hold",  annotations: { readOnlyHint: false, consequentialHint: true } },
//   { name: "get_hold_status",       annotations: { readOnlyHint: true } },
// ]

// In the browser: registers the tools when WebMCP is available, otherwise does nothing.
const registration = await registerLocalBusinessTools({ truth: businesses[0] });
console.log(registration.supported, registration.registered);
```

Every input schema is a strict JSON Schema object (`additionalProperties: false`, `required`, `pattern` for dates, times, and hold IDs). Inputs are checked again before a handler runs.

`registerLocalBusinessTools` looks for `document.modelContext.registerTool`, then `navigator.modelContext.registerTool`, then `window.toolManager.registerTool` (the newer spec shape with `naturalLanguageProperties`), and registers nothing when none exists. It returns `unregister()`, which aborts the registration signal.

Default handlers:

- `get_business_info` returns the published facts.
- `check_availability` refuses party sizes above capacity, calls the published availability endpoint when there is one, and otherwise answers `available: "unknown"` with the opening hours.
- `request_booking_hold` creates a hold in an in-memory `HoldStore` and moves it to `pending_owner_approval`. If you pass a `fetch` implementation and the page publishes a booking endpoint, it posts the request there instead, with an `idempotency_key`.
- `get_hold_status` reads the store, or the published hold-status endpoint when you pass `fetch`.

If the caller omits `idempotency_key`, one is derived from the business, date, party size, start time, and contact, so a retried request returns the same hold instead of a second one. Pass your own `handlers` to connect the tools to your booking system.

The in-memory store lives in the page. It is fine for demos and tests; a real site should keep holds on its server and pass handlers that call it.

### Hold state machine

```ts
import { HoldStateMachine } from "webmcp-local";

let hold = HoldStateMachine.create(
  { business: "Cedar Creek Barn", date: "2027-06-12", partySize: 120 },
  { now: "2027-01-10T10:00:00Z", ttlMinutes: 48 * 60 },
);
// hold.id === "hold_cedar-creek-barn_2027-06-12_<12 hex chars>"

hold = HoldStateMachine.transition(hold, "request_approval");
hold = HoldStateMachine.transition(hold, "approve");   // owner decision
hold = HoldStateMachine.expireIfDue(hold);
```

```text
                 request_approval
   held ---------------------------> pending_owner_approval
    |  |                               |        |        |
    |  +---- cancel --> cancelled      |        |        +-- approve --> approved ---- cancel --> cancelled
    |                                  |        +---------- decline --> declined
    +-------------- expire ------------+------------------- expire --> expired
                   (only once the deadline has passed)
```

Rules:

- Transitions are pure: each call returns a new record and leaves the input unchanged.
- Illegal transitions throw `HoldError` with code `invalid_transition`.
- An open hold (`held` or `pending_owner_approval`) is due when `now >= expiresAt`. After that, only `expire` is accepted; any other event throws `hold_expired`. `expire` before the deadline is rejected.
- Approved holds do not expire. `declined`, `expired`, and `cancelled` are final.
- Hold IDs are deterministic: the same business, date, and idempotency key always give the same ID.
- `HoldStore` adds idempotent creation: a retry with the same key returns the first hold (`replayed: true`), and reusing a key with different details throws `idempotency_conflict`.

## How it fits together

```text
  Business website (HTML)
        |
        v
  <script type="application/ld+json">      extractLocalTruth()
        |                                   |
        v                                   v
  LocalBusinessTruth  ---------->  validateLocalTruth()  --> errors, warnings, score
        |
        +-------------->  generateLlmsTxt()   --> /llms.txt        --> validateLlmsTxt()
        |
        +-------------->  createWebMcpTools() --> tool manifest
        |                        |
        |                        v
        |               registerLocalBusinessTools()
        |                        |  document.modelContext / navigator.modelContext / window.toolManager
        |                        v
        |               get_business_info . check_availability . request_booking_hold . get_hold_status
        |                                                        |
        +--------------------------------------------------------v
                                                   HoldStateMachine / HoldStore
                                     held -> pending_owner_approval -> approved | declined | expired
```

## Publishing hints for business websites

- Keep one JSON-LD block per page, or use `@graph`, and give the business a stable `@id`.
- Publish the time zone as an `additionalProperty` named `timezone` with an IANA value such as `Europe/London`.
- Point a `ReserveAction` at the page or endpoint where a hold can be requested.
- Say in your policies that a hold is not a booking until the owner approves it.

## Development

```sh
npm ci
npm run typecheck
npm run build
npx vitest run
npm pack --dry-run
```

## License

Apache-2.0. See [LICENSE](./LICENSE).

Made by Sascha Witaseck, who is building [Carver](https://meetcarver.com), the all-in-one platform local businesses run on.
