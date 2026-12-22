import { commandFor, type CommerceJourneyCall, type JourneyProof } from "./commerce-journey-command.js";
import type { CommerceJourneyCases } from "./commerce-journey-stub.js";
import { FSM_COMMANDS } from "./commerce-journey-fixture.js";
import type {
  FixtureListing, FixtureResaleRead, ListingSummary, ResaleReadBodies, ResaleReadInputs,
  ResaleReadRequest, ResaleReadResult, ResaleReadWatermark,
} from "./resale-market-reads.js";
import { parseReadInput, sameReadWatermark, type Schema } from "./resale-read-schema.js";
import { sha256Hex } from "./sha256.js";
import { ProtocolError, type ResaleCaseView } from "./types.js";

type Source = "resale" | "settlement";
type Recovery = ResaleReadInputs["get_operation_recovery"];
type FixtureRead = ResaleReadRequest<FixtureResaleRead>;
type Accepted = { actor: string; subject: Recovery["subject"]; source: Source; position: number; proof: JourneyProof };
type Command = ReturnType<typeof commandFor>;
// Pinned integration gate limits shared by both recovery sources.
const RECOVERY_RECEIPTS = 128;
const RECOVERY_IDENTITIES = 2048;

// App-local fixture limits, independent of recovery receipts and identities.
const STUB_READ_CUTS = 64;
const STUB_READ_CURSORS = 128;

function retainBounded<K, V>(entries: Map<K, V>, key: K, value: V, capacity: number): void {
  // Map.set preserves the original FIFO position when a token is reissued.
  entries.set(key, value);
  if (entries.size > capacity) {
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }
}

const identifier = { type: "string", minLength: 1, maxLength: 100 };
const natural = { type: "integer", minimum: 0 };
const listingLimit = { type: "integer", minimum: 1, maximum: 100, default: 20 };
const fixedString = (length: number) => ({ type: "string", minLength: length, maxLength: length });
const closedObject = (required: Record<string, Schema>, optional: Record<string, Schema> = {}): Schema => ({
  type: "object", additionalProperties: false, properties: { ...required, ...optional }, required: Object.keys(required),
});
const watermarkInput = closedObject({
  source: identifier, generation: fixedString(32), journal_entries: natural, token: fixedString(64),
}, { logical_time_ms: natural });
const pointRequest = (required: Record<string, Schema> = {}, optional: Record<string, Schema> = {}) =>
  closedObject({ actor: identifier, ...required }, { minimum_watermark: watermarkInput, ...optional });

/** Request shapes from the pinned OpenAPI, used only by the in-process stub. */
export const STUB_RESALE_REQUEST_SCHEMAS = {
  list_open_listings: pointRequest({}, { limit: listingLimit, cursor: fixedString(54) }),
  get_listing: pointRequest({ listing_id: identifier }),
  get_right: pointRequest({ right_id: identifier }),
  get_presentation: pointRequest({ right_id: identifier, version: natural, holder_role: identifier }),
  get_settlement: pointRequest({ listing_id: identifier }),
  get_operation_recovery: {
    ...closedObject({ actor: identifier, subject: closedObject({ action: identifier, field: identifier, id: identifier }) }, {
      through: watermarkInput, request_cut: { type: "boolean", const: true }, operation_id: identifier,
      trace_id: { ...identifier, maxLength: 64 },
    }),
    allOf: [
      { oneOf: [{ required: ["operation_id"] }, { required: ["trace_id"] }] },
      { oneOf: [{ required: ["through"] }, { required: ["request_cut"] }] },
    ],
  },
} satisfies Record<FixtureResaleRead, Schema>;

function listingSummary(listing: ResaleCaseView): ListingSummary {
  const amount = listing.fixtureAmount;
  if (amount === undefined) throw new ProtocolError("Fixture listing amount is missing.", "INVALID_STUB_OBSERVATION");
  return {
    listing_id: listing.listingId, show_id: listing.showId, amount,
    expires_ms: Date.parse(listing.expiresAt), expired: listing.expired, phase: listing.phase, currency: "KRW",
  };
}

function listingView(listing: ResaleCaseView): FixtureListing {
  return {
    ...listingSummary(listing), right_id: listing.rightId, seller_role: listing.sellerRole, holder_role: listing.holderRole,
    current_version: listing.currentVersion, payment_ref: listing.paymentRef,
    ownership_transferred: listing.ownershipTransferred, transfer_id: listing.transferId,
    settlement_id: listing.settlementId, settlement_gate: listing.settlementGate, funds_executed: false,
  };
}

/** Observations of the existing page-local journey stores. Watermarks and receipts are synthetic. */
export class StubResaleReads {
  private readonly generation = sha256Hex(String(Math.random())).slice(0, 32);
  private readonly positions = { resale: 0, settlement: 0 };
  private logicalTime = 0;
  private readonly listed = new Set<string>();
  private readonly attempts = new Map<string, { fingerprint: string; receiptNumber?: number } | null>();
  private identitySlotsUsed = 0;
  private readonly receipts = new Map<number, Accepted>();
  private readonly cuts = new Map<string, ResaleReadWatermark>();
  private readonly cursors = new Map<string, { actor: string; limit: number; position: number; offset: number }>();
  private readonly showOrganizers = new Map<string, string>();
  private readonly debtors = new Map<string, string>();

  constructor(private readonly stores: () => CommerceJourneyCases | undefined) {}

  recordAttempt(call: CommerceJourneyCall) {
    const command = commandFor(call);
    const { operationId, actor, action, body } = command;
    const fingerprint = JSON.stringify([actor, action, body]);
    const prior = this.attempts.get(operationId);
    if (prior === undefined) {
      if (this.identitySlotsUsed < RECOVERY_IDENTITIES) {
        this.attempts.set(operationId, { fingerprint });
        this.identitySlotsUsed++;
      }
    } else if (prior && prior.fingerprint !== fingerprint) {
      // Keep an ambiguous identity fenced even if the conflicting write is refused.
      this.attempts.set(operationId, null);
    }
    // The gate reserves operation IDs first, then a fresh request trace even for refused attempts.
    // The stub has no HTTP trace to expose, but accounts for its slot so recovery saturates at the same point.
    const traceRetained = this.identitySlotsUsed < RECOVERY_IDENTITIES;
    if (traceRetained) this.identitySlotsUsed++;
    return { command, traceRetained };
  }

  record({ operationId, action, actor, body }: Command, proof: JourneyProof, traceRetained: boolean): void {
    if (action === "reservation_register_show") this.showOrganizers.set(String(body.show_id), String(body.organizer_role));
    if (action === "settlement_initiate") this.debtors.set(String(body.settlement_id), String(body.debtor_role));
    if (action === "resale_list_resale") this.listed.add(String(body.listing_id));
    if (action === "resale_set_clock") this.logicalTime = Number(body.now_ms);
    const source = action.startsWith("resale_") ? "resale" : action.startsWith("settlement_") ? "settlement" : undefined;
    if (!source) return;
    const position = ++this.positions[source];
    if (source === "resale") this.cursors.clear();
    const attempt = this.attempts.get(operationId);
    const recordsFirstReceipt = attempt && attempt.receiptNumber === undefined;
    if (!traceRetained && !recordsFirstReceipt) return;
    const receiptNumber = this.positions.resale + this.positions.settlement;
    const field = FSM_COMMANDS[action][0];
    const id = String(body[field] ?? source);
    this.receipts.set(receiptNumber, { actor, subject: { action, field, id }, source, position, proof: { ...proof } });
    if (this.receipts.size > RECOVERY_RECEIPTS) {
      const oldest = this.receipts.keys().next();
      if (!oldest.done) this.receipts.delete(oldest.value);
    }
    // Keep the first receipt number after eviction so this identity cannot resolve to a newer write.
    if (recordsFirstReceipt) attempt.receiptNumber = receiptNumber;
  }

  private watermark(source: Source): ResaleReadWatermark {
    const values = { source, generation: this.generation, journal_entries: this.positions[source],
      ...(source === "resale" ? { logical_time_ms: this.logicalTime } : {}),
    };
    const token = sha256Hex(JSON.stringify(values));
    const cut = { ...values, token };
    retainBounded(this.cuts, token, cut, STUB_READ_CUTS);
    return cut;
  }

  private covers(source: Source, cut: ResaleReadWatermark): boolean {
    const issued = this.cuts.get(cut.token);
    return issued !== undefined && issued.source === source && sameReadWatermark(issued, cut);
  }

  read(request: FixtureRead): ResaleReadResult<FixtureResaleRead> {
    const query = request.query;
    if (!Object.hasOwn(STUB_RESALE_REQUEST_SCHEMAS, query)) throw new ProtocolError("Resale read is outside the fixture port.", "NOT_BOUND");
    const refused = (status: number, error: string) =>
      ({ kind: "REFUSED", query, status, error, retry_granted: false } as const);
    let validated: FixtureRead;
    try {
      const { input } = parseReadInput(request.input, STUB_RESALE_REQUEST_SCHEMAS[query]);
      validated = { query, input } as FixtureRead;
    } catch {
      return refused(400, "READ_REQUEST_INVALID");
    }
    const observed = (body: ResaleReadBodies[FixtureResaleRead], cut: ResaleReadWatermark) =>
      ({ kind: "FIXTURE_ONLY", query, source: "stub", observation: { body, accepted_through: { ...cut } } } as ResaleReadResult<FixtureResaleRead>);
    if (validated.query === "get_operation_recovery") {
      const { input } = validated;
      const unknown = { kind: "FIXTURE_ONLY", query: validated.query, source: "stub", observation: { status: "UNKNOWN", retry_granted: false } } as const;
      const receiptNumber = input.operation_id ? this.attempts.get(input.operation_id)?.receiptNumber : undefined;
      const receipt = receiptNumber === undefined ? undefined : this.receipts.get(receiptNumber);
      if (!receipt || receipt.actor !== input.actor ||
          receipt.subject.action !== input.subject.action || receipt.subject.field !== input.subject.field ||
          receipt.subject.id !== input.subject.id) return unknown;
      if (input.request_cut) return observed({ status: "CUT_AVAILABLE", retry_granted: false }, this.watermark(receipt.source));
      return input.through && this.covers(receipt.source, input.through) && input.through.journal_entries >= receipt.position
        ? observed({ status: "ACCEPTED", retry_granted: false, receipt: { ...receipt.proof } }, input.through)
        : unknown;
    }
    const { input } = validated;
    const source = query === "get_settlement" ? "settlement" : "resale";
    if (input.minimum_watermark && !this.covers(source, input.minimum_watermark)) {
      return refused(422, "READ_WATERMARK_UNMET");
    }
    const cases = this.stores();
    const watermark = this.watermark(source);
    if (validated.query === "list_open_listings") {
      const { input } = validated;
      const limit = input.limit ?? listingLimit.default;
      const cursor = input.cursor ? this.cursors.get(input.cursor) : undefined;
      if (input.cursor !== undefined && (!cursor || cursor.actor !== input.actor || cursor.limit !== limit ||
          cursor.position !== watermark.journal_entries)) return refused(422, "READ_CURSOR_REFUSED");
      const offset = cursor?.offset ?? 0;
      const entries = cases ? [...this.listed].map(id => cases.resale.view(id)).filter(
        row => row.phase === "LISTED" && row.attached && !row.expired).map(listingSummary) : [];
      const end = offset + limit;
      const truncated = end < entries.length;
      const next_cursor = truncated ? sha256Hex(JSON.stringify([watermark.token, input.actor, limit, end])).slice(0, 54) : null;
      if (next_cursor) {
        retainBounded(this.cursors, next_cursor, {
          actor: input.actor, limit, position: watermark.journal_entries, offset: end,
        }, STUB_READ_CURSORS);
      }
      return observed({ entries: entries.slice(offset, end), next_cursor, truncated }, watermark);
    }
    const notFound = refused(404, "NOT_FOUND");
    if (!cases) return notFound;
    try {
      switch (validated.query) {
        case "get_listing": {
          const listing = cases.resale.view(validated.input.listing_id);
          if (listing.sellerRole !== input.actor && (!listing.ownershipTransferred || listing.holderRole !== input.actor)) return notFound;
          return observed(listingView(listing), watermark);
        }
        case "get_settlement": {
          const listing = cases.resale.view(validated.input.listing_id);
          if (!listing.settlementId) return notFound;
          const settlement = cases.settlement.view(listing.settlementId);
          if (input.actor !== this.debtors.get(listing.settlementId) && input.actor !== this.showOrganizers.get(listing.showId)) return notFound;
          if (settlement.eventId !== listing.listingId &&
              !(listing.listingId === "listing-A" && listing.settlementId === "settle-resale" && settlement.eventId === "trade-resale-A")) return notFound;
          return observed({ settlement_id: settlement.settlementId, phase: settlement.phase, trade_id: settlement.eventId, funds_executed: false }, watermark);
        }
        case "get_right":
        case "get_presentation": {
          const { input } = validated;
          const ticket = cases.resale.viewRight(input.right_id);
          if (ticket.holderRole !== input.actor) return notFound;
          const identity = { right_id: ticket.rightId, holder_role: ticket.holderRole, version: ticket.version };
          const right = { ...identity, listing_id: ticket.activeListingId };
          if (validated.query === "get_right") return observed({ right, ticket: { ...identity, active_listing_id: ticket.activeListingId } }, watermark);
          const { version, holder_role } = validated.input;
          return observed({ right, presentation: { right_id: ticket.rightId, version, holder_role,
            current_version: ticket.version, current_holder_role: ticket.holderRole,
            matches_current_right: ticket.eligible && ticket.version === version && ticket.holderRole === holder_role,
            venue_credential_reissued: false, admission_routing_production: false } }, watermark);
        }
      }
    } catch (error) {
      if (error instanceof ProtocolError && ["UNKNOWN_LISTING", "UNKNOWN_RIGHT", "UNKNOWN_SETTLEMENT"].includes(error.code ?? "")) return notFound;
      throw error;
    }
  }
}
