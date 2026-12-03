import type { ResaleReadWireBodies } from "./resale-read-wire.js";

/** Read selectors stay separate from synthetic product IDs and local-call commands. */
export const PRODUCT_RESALE_READS = [
  "product search", "product detail", "variants", "quotes", "offers", "trade history", "price series",
] as const;

export type ProductResaleRead = (typeof PRODUCT_RESALE_READS)[number];

export function productResaleRead<Q extends ProductResaleRead>(query: Q) {
  return { kind: "NOT_BOUND", query, reason: "Product and Protocol decisions are pending." } as const;
}

export interface ResaleReadWatermark {
  source: string;
  generation: string;
  journal_entries: number;
  logical_time_ms?: number;
  token: string;
}

type ReadPoint = { actor: string; minimum_watermark?: ResaleReadWatermark };
type ReadIdentity = { operation_id: string; trace_id?: never } | { trace_id: string; operation_id?: never };
type ReadCut = { through: ResaleReadWatermark; request_cut?: never } | { request_cut: true; through?: never };

export interface ResaleReadInputs {
  list_open_listings: ReadPoint & { limit?: number; cursor?: string };
  get_listing: ReadPoint & { listing_id: string };
  get_right: ReadPoint & { right_id: string };
  get_presentation: ReadPoint & { right_id: string; version: number; holder_role: string };
  get_settlement: ReadPoint & { listing_id: string };
  get_operation_recovery: ReadIdentity & ReadCut & { actor: string; subject: { action: string; field: string; id: string } };
}

export type FixtureResaleRead = keyof ResaleReadInputs;
export type ResaleReadName = FixtureResaleRead | ProductResaleRead;
export type ResaleReadRequest<Q extends ResaleReadName = ResaleReadName> = {
  [K in Q]: K extends FixtureResaleRead ? { query: K; input: ResaleReadInputs[K] } : { query: K };
}[Q];

export function hasSurroundingWhitespace(id: string): boolean {
  const first = id.charCodeAt(0);
  const last = id.charCodeAt(id.length - 1);
  // The producer's str.strip() also treats the four C0 separators as whitespace.
  return /^\p{White_Space}|\p{White_Space}$/u.test(id) ||
    (first >= 0x1c && first <= 0x1f) || (last >= 0x1c && last <= 0x1f);
}

export interface ListingSummary {
  listing_id: string;
  show_id: string;
  amount: number;
  currency: string;
  expires_ms: number;
  expired: boolean;
  phase: string;
}

export interface FixtureListing extends ListingSummary {
  right_id: string;
  seller_role: string;
  holder_role: string;
  current_version: number;
  payment_ref: string | null;
  ownership_transferred: boolean;
  transfer_id: string | null;
  settlement_id: string | null;
  settlement_gate: string;
  funds_executed: false;
}

interface FixtureRight {
  right_id: string;
  holder_role: string;
  version: number;
  listing_id: string | null;
}

interface FixturePresentation {
  right_id: string;
  version: number;
  holder_role: string;
  current_version: number;
  current_holder_role: string;
  matches_current_right: boolean;
  venue_credential_reissued: false;
  admission_routing_production: false;
}

export type RecoveryBody = { retry_granted: false } & (
  | { status: "CUT_AVAILABLE" }
  | { status: "ACCEPTED"; receipt: Readonly<Record<string, unknown>> }
);
export type UnknownRecovery = { status: "UNKNOWN"; retry_granted: false };

/** Fields consumed by the screens. Validated gate responses retain their full fixture body. */
export interface ResaleReadBodies {
  list_open_listings: { entries: ListingSummary[]; next_cursor: string | null; truncated: boolean };
  get_listing: FixtureListing;
  get_right: {
    right: FixtureRight;
    ticket: { right_id: string; holder_role: string; version: number; active_listing_id: string | null };
  };
  get_presentation: { right: FixtureRight; presentation: FixturePresentation };
  get_settlement: { settlement_id: string; phase: string; trade_id: string; funds_executed: false };
  get_operation_recovery: RecoveryBody;
}

export interface FixtureReadEnvelope<Q extends FixtureResaleRead> {
  read_schema_version: "0.1";
  fixture_mode: "REFERENCE_IN_MEMORY";
  query_digest: string;
  accepted_through: ResaleReadWatermark;
  body: ResaleReadWireBodies[Q];
}

export type ResaleReadRefusal = { kind: "REFUSED"; status: number; error: string; retry_granted: false };
export type ResaleReadResult<Q extends ResaleReadName> =
  Q extends ProductResaleRead ? ReturnType<typeof productResaleRead<Q>> :
  Q extends FixtureResaleRead ?
    | { kind: "NOT_BOUND"; query: Q; reason: string }
    | (ResaleReadRefusal & { query: Q })
    | { kind: "FIXTURE_ONLY"; query: Q; source: "integration-gate"; observation: FixtureReadEnvelope<Q> | (Q extends "get_operation_recovery" ? UnknownRecovery : never) }
    | { kind: "FIXTURE_ONLY"; query: Q; source: "stub"; observation: { accepted_through: ResaleReadWatermark; body: ResaleReadBodies[Q] } | (Q extends "get_operation_recovery" ? UnknownRecovery : never) }
  : never;

export interface ResaleReadPort {
  readResale<Q extends ResaleReadName>(request: { query: Q } & ResaleReadRequest<Q>): Promise<ResaleReadResult<Q>>;
}

export function isProductResaleRead(query: string): query is ProductResaleRead {
  return (PRODUCT_RESALE_READS as readonly string[]).includes(query);
}
