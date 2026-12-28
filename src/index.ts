/**
 * webmcp-local: open discovery and booking-hold helpers for local business websites.
 */

export {
  extractLocalTruth,
  validateLocalTruth,
  findJsonLdBlocks,
  formatAddress,
  LOCAL_BUSINESS_TYPES,
} from "./jsonld.js";
export type { BusinessValidation, ValidationReport } from "./jsonld.js";

export { createWebMcpTools, registerLocalBusinessTools, findWebMcpRegistrar, businessInfo } from "./tools.js";
export type {
  WebMcpToolDefinition,
  LocalToolName,
  CreateToolsOptions,
  RegisterOptions,
  RegistrationResult,
  ToolHandlers,
  HoldRequestInput,
  WebMcpApi,
  JsonSchema,
} from "./tools.js";

export { generateLlmsTxt, validateLlmsTxt, parseLlmsTxt } from "./llms.js";
export type {
  GenerateLlmsTxtOptions,
  LlmsTxtValidation,
  ParsedLlmsTxt,
  LlmsTxtSection,
  LlmsTxtLink,
} from "./llms.js";

export {
  HoldStateMachine,
  HoldStore,
  HoldError,
  createHoldId,
  deriveIdempotencyKey,
  isHoldId,
  HOLD_STATES,
  HOLD_TRANSITIONS,
  TERMINAL_HOLD_STATES,
} from "./holds.js";
export type {
  HoldState,
  HoldEvent,
  HoldRecord,
  HoldRequest,
  HoldHistoryEntry,
  HoldErrorCode,
  CreateHoldOptions,
  CreateHoldResult,
  HoldStoreOptions,
} from "./holds.js";

export { sha256Hex, canonicalJson, slugify, isIsoDate } from "./hash.js";

export type {
  Diagnostic,
  DiagnosticLevel,
  ExtractionResult,
  JsonLdBlock,
  LocalBusinessTruth,
  PostalAddressTruth,
  GeoTruth,
  OfferTruth,
  OpeningHoursTruth,
  ActionTruth,
  PolicyTruth,
  BookingEndpoints,
} from "./types.js";

export const VERSION = "0.1.0";
