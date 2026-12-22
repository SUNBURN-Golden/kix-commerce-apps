import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import fsmRaw from "../vendor/commerce-journey/docs/contracts/openapi/fsm-command-contract.json?raw";
import type { commandFor, FixtureStep } from "./commerce-journey-command.js";
import manifestRaw from "../vendor/kix-sdk-0/compat/manifests/manifest.commerce-resale-read-transport-1.json?raw";
import sidecarRaw from "../vendor/kix-sdk-0/compat/manifests/manifest.commerce-resale-read-transport-1.json.sha256?raw";
import profileRaw from "../vendor/kix-sdk-0/compat/profiles/commerce-resale-read-transport-1.profile.json?raw";
import { canonicalStringify } from "#kix-sdk-0/jsonschema";
import { FIXTURE_PAYMENT_REF } from "./commerce-fixture-fields.js";
import { FSM_BASE_KEYS, FSM_COMMANDS } from "./commerce-journey-fixture.js";
import { scanFsmReceipt, verifyFirstFsmReceipt, verifyFsmReceipt } from "./commerce-journey-receipts.js";
import { OPENAPI_INTEGRATION_GATE_PIN, readPinnedIntegrationGateDocument } from "./integration-gate-pin.js";
import { OPENAPI_CONTRACT_PIN } from "./openapi-contract-pin.js";
import { enforceRemotePayloadGuards } from "./payload-guards.js";
import { isRecord } from "./record.js";
import {
  type FixtureResaleRead, type ResaleReadInputs, type ResaleReadRequest, type ResaleReadResult, type ResaleReadWatermark,
} from "./resale-market-reads.js";
import { RESALE_READ_PATHS } from "./resale-read-paths.js";
import { hasSurroundingWhitespace, matchesReadSchema, parseReadInput, sameReadWatermark, type Schema } from "./resale-read-schema.js";
import { requireSdkPin } from "./sdk-pin.js";
import { sha256Hex } from "./sha256.js";
import { ProtocolError } from "./types.js";

const revision = "commerce-resale-read-transport-1";
const manifestDigest = "a3fe9d4a96ee4d27881423f88de104aa77e44000c14890e75662e76f7d205bbe";
const profileDigest = "cef261993fa1371a74d12afb9266bc179839f9cb0eb3201b86a3846f0ceb1517";
const kind = "SEMANTIC_CONFORMANCE";
const grant = "local fixture resale reads only";

export function verifyResaleReadGrant(manifestBytes = manifestRaw, sidecar = sidecarRaw, profileBytes = profileRaw): void {
  const sdk = requireSdkPin();
  if (sha256Hex(manifestBytes) !== manifestDigest || sidecar !== `${manifestDigest}\n` ||
      sha256Hex(profileBytes) !== profileDigest) {
    throw new ProtocolError("Resale read qualification bytes differ from the reviewed grant.", "NOT_BOUND");
  }
  const manifest = JSON.parse(manifestBytes);
  const profile = JSON.parse(profileBytes);
  if (manifest.profile_kind !== kind || manifest.profile_revision !== revision || manifest.profile_sha256 !== profileDigest ||
      profile.profile_kind !== kind || profile.profile_revision !== revision || profile.grants !== grant ||
      manifest.producer.repository !== sdk.producerRepo ||
      manifest.contract.contract_only.sha256 !== OPENAPI_CONTRACT_PIN.openApiFileSha256 ||
      profile.catalogue.openapi_sha256 !== OPENAPI_CONTRACT_PIN.openApiFileSha256 ||
      manifest.contract.integration_gate.sha256 !== OPENAPI_INTEGRATION_GATE_PIN.openApiFileSha256 ||
      manifest.sdk_output.sha256 !== sdk.catalogueSha256 ||
      sdk.producerMergeSha !== OPENAPI_INTEGRATION_GATE_PIN.protocolMergeSha ||
      sdk.producerMergeSha !== OPENAPI_CONTRACT_PIN.protocolMainSha) {
    throw new ProtocolError("Resale read qualification differs from the active pins.", "NOT_BOUND");
  }
}

type Content = { content: { "application/json": { schema: Schema } } };
type ReadOperation = {
  operationId: string;
  requestBody: Content & { required: boolean };
  responses: Record<string, Content>;
  "x-kix-transport": string;
  "x-kix-production-endpoint": boolean;
};
type GateDocument = { paths: Record<string, { post?: ReadOperation }>; components: { schemas: Record<string, Schema> } };
type Exchange = (path: string, init: RequestInit, send: typeof sendDirectRead) => Promise<{
  status: number; body: unknown; trace: { requestId: string; correlationId: string };
}>;

let document: GateDocument | undefined;
function qualifiedDocument(): GateDocument {
  if (!document) {
    verifyResaleReadGrant();
    verifyFsmCatalogue();
    document = readPinnedIntegrationGateDocument() as GateDocument;
  }
  return document;
}

const schemaOf = (content: Content) => content.content["application/json"].schema;

function invalidResponse(trace: { requestId: string; correlationId: string }): never {
  throw new ProtocolError("Integration gate returned an invalid or miscorrelated resale read.", "GATE_STATUS", trace);
}

type Recovery = ResaleReadInputs["get_operation_recovery"];
type QualifiedCommand = ReturnType<typeof commandFor>;
type JournalPosition = Pick<ResaleReadWatermark, "generation" | "journal_entries">;
type ObservedWrite = { step: FixtureStep; command: QualifiedCommand; trace: string; before?: JournalPosition; receiptDigest?: string };
type FsmRoute = { machine: string; op: string; subject_field: string };
let fsm: Record<string, FsmRoute> | undefined;

// FixtureListing exposes a string. These are the listing phases in the pinned resale FSM.
const listingPhases = new Set(["LISTED", "BUY_HELD", "PAYMENT_NOTED", "TRANSFERRED", "CLOSED", "CANCELLED"]);

function verifyFsmCatalogue() {
  if (sha256Hex(fsmRaw) !== OPENAPI_INTEGRATION_GATE_PIN.fsmSourceSha256) {
    throw new ProtocolError("Recovery subject catalogue differs from the pinned FSM source.", "NOT_BOUND");
  }
  fsm = JSON.parse(fsmRaw).commands as Record<string, FsmRoute>;
}

/** Correlates recovery with local write attempts and same-generation source positions. */
export class ResaleRecoveryAttempts {
  private readonly attempts: ObservedWrite[] = [];
  private readonly positions = new Map<string, JournalPosition>();

  observePosition({ source, generation, journal_entries }: ResaleReadWatermark): void {
    const previous = this.positions.get(source);
    if (previous?.generation !== generation || previous.journal_entries < journal_entries) {
      this.positions.set(source, { generation, journal_entries });
    }
  }

  begin(step: FixtureStep, command: QualifiedCommand) {
    let attempt: ObservedWrite | undefined;
    return {
      dispatch: (trace: string) => {
        const source = command.action.split("_", 1)[0];
        if (source !== "resale" && source !== "settlement") return;
        attempt = { step, command, trace, before: this.positions.get(source) };
        this.attempts.push(attempt);
        if (this.attempts.length > 128) this.attempts.shift();
      },
      confirmed: (receipt: unknown) => { if (attempt) attempt.receiptDigest = sha256Hex(canonicalStringify(receipt)); },
    };
  }

  matches(input: Recovery, watermark: ResaleReadWatermark, receipt: Record<string, unknown>): boolean {
    const matchesSubject = (command: QualifiedCommand) => command.actor === input.actor &&
      command.action === input.subject.action && command.body[input.subject.field] === input.subject.id;
    const cutPrecedesDispatch = ({ before }: ObservedWrite) => before?.generation === watermark.generation &&
      before.journal_entries >= watermark.journal_entries;
    if (input.trace_id === undefined) {
      // A repeated operation ID can still recover an earlier adapter's first receipt.
      // Only a locally confirmed first receipt ties that receipt to this dispatch.
      return !this.attempts.some(attempt => attempt.command.operationId === input.operation_id &&
        matchesSubject(attempt.command) && cutPrecedesDispatch(attempt) && attempt.receiptDigest !== undefined &&
        attempt.receiptDigest === sha256Hex(canonicalStringify(receipt)));
    }
    const attempt = this.attempts.find(({ trace }) => trace === input.trace_id);
    if (attempt === undefined) return true;
    const { step, command } = attempt;
    if (cutPrecedesDispatch(attempt) || !matchesSubject(command)) return false;
    try {
      verifyFsmReceipt(receipt, step, command.action, command.body, command.expectation);
      return attempt.receiptDigest === undefined || attempt.receiptDigest === sha256Hex(canonicalStringify(receipt));
    } catch {
      return false;
    }
  }
}

function recoverableSource(subject: Recovery["subject"]) {
  const entry = fsm && Object.hasOwn(fsm, subject.action) ? fsm[subject.action] : undefined;
  if (entry && entry.subject_field === subject.field && (entry.machine === "resale" || entry.machine === "settlement")) {
    return { source: entry.machine, op: entry.op } as const;
  }
}

function validFixtureId(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && [...value].length <= 100 && !hasSurroundingWhitespace(value);
}

function validListingFacts(listing: Record<string, unknown>): boolean {
  const { phase } = listing;
  if (typeof phase !== "string" || !listingPhases.has(phase)) return false;
  const terminal = phase === "CLOSED" || phase === "CANCELLED";
  const transferred = phase === "TRANSFERRED" || phase === "CLOSED";
  const open = !terminal && !transferred;
  const paid = phase === "PAYMENT_NOTED" || transferred;
  const { payment_ref: paymentReference, transfer_id: transferId } = listing;
  const validPaymentReference = typeof paymentReference === "string" && FIXTURE_PAYMENT_REF.test(paymentReference);
  const unbound = listing.settlement_id === null;
  const committed = listing.settlement_gate === "MOCK_COMMIT_OBSERVED";
  if (listing.terminal !== terminal || (!open && listing.expired === true) ||
      (listing.attached === true && (!open || listing.expired === true)) ||
      listing.ownership_transferred !== transferred || unbound !== (listing.settlement_gate === "UNBOUND") ||
      listing.mock_settlement_commit_observed !== committed) return false;
  if (paid ? !validPaymentReference : paymentReference !== null) return false;
  if (!transferred) return transferId === null && !committed;
  return validFixtureId(transferId) && typeof listing.version === "number" && Number.isSafeInteger(listing.version) &&
    Number.isSafeInteger(listing.version_after) && listing.version_after === listing.version + 1 &&
    committed === !unbound;
}

function validSettlementCommit(settlement: Record<string, unknown>): boolean {
  return settlement.phase === "COMMITTED" ? validFixtureId(settlement.commit_movement_id) : settlement.commit_movement_id === null;
}

function cutCoversSubject(watermark: ResaleReadWatermark, view: Record<string, unknown>): boolean {
  // The subject's journal count is a lower bound. The gate checks the receipt's absolute position.
  const count = view.accepted_entries;
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0 && count <= watermark.journal_entries;
}

function transferFitsCut(watermark: ResaleReadWatermark, listing: Record<string, unknown>, transferId: string, time: number): boolean {
  // Adoption, listing, payment and acceptance each require a source entry.
  // A positive clock and a settlement binding require their own entries too.
  const clock = time > 0;
  const bindingEntries = Number(listing.settlement_id !== null);
  const minimum = 4 + Number(clock) + bindingEntries;
  if (watermark.journal_entries !== minimum) return watermark.journal_entries > minimum;

  // At the minimum there is no room for a hold or any other write. The
  // listing counts list, payment, transfer and binding, plus subject ID overlaps.
  const listingSubjects = [listing.listing_id, transferId];
  const counted = 3 + bindingEntries + Number(listingSubjects.includes(listing.right_id)) +
    Number(clock && listingSubjects.includes("clock"));
  return listing.accepted_entries === counted;
}

function validRecoveredTransfer(receipt: Record<string, unknown>, listing: Record<string, unknown>, transferId: string): boolean {
  const { evidence } = receipt;
  if (listing.phase !== "TRANSFERRED" || !isRecord(evidence) || evidence.currency !== listing.currency ||
      ![evidence.seller_due, evidence.organizer_due, evidence.platform_due].every(value => Number.isSafeInteger(value))) return false;
  try {
    verifyFirstFsmReceipt(receipt, "resale_accept_resale", { transfer_id: transferId });
    return true;
  } catch {
    return false;
  }
}

/** The gate correlates actor and attempt identity. Check the receipt's published subject and first-acceptance shape. */
function validRecovery(pin: GateDocument, input: Recovery, watermark: ResaleReadWatermark,
  body: Record<string, unknown>, attempts?: ResaleRecoveryAttempts): boolean {
  const route = recoverableSource(input.subject);
  if (!route || watermark.source !== route.source || watermark.journal_entries === 0) return false;
  if (body.status === "CUT_AVAILABLE") return input.request_cut === true;
  const receipt = body.receipt;
  if (!input.through || !sameReadWatermark(watermark, input.through) || !isRecord(receipt)) return false;
  const { source, op } = route;
  const action = input.subject.action;
  const base = FSM_BASE_KEYS[source];
  const known = Object.hasOwn(FSM_COMMANDS, action) ? FSM_COMMANDS[action as keyof typeof FSM_COMMANDS] : undefined;
  // The pinned resale release_hold and close routes return listing and right views too.
  const keys = [...base, ...(known?.[1] ?? (source === "resale" ? ["listing", "right"] : []))];
  if (Object.keys(receipt).length !== keys.length || !keys.every(key => Object.hasOwn(receipt, key)) ||
      receipt.duplicate !== false || receipt.applied !== op ||
      receipt.provenance !== (source === "resale" ? "MOCK_GATE_ONLY" : "MOCK_SETTLEMENT_ONLY") ||
      receipt.funds_executed !== false || receipt.external_payment !== "UNSUPPORTED" ||
      (attempts && !attempts.matches(input, watermark, receipt))) return false;
  const { field, id } = input.subject;
  const schemas = pin.components.schemas;
  if (source === "settlement") {
    const response = pin.paths[RESALE_READ_PATHS.get_settlement]?.post?.responses["200"];
    const schema = response && schemaOf(response).properties?.body;
    const { settlement } = receipt;
    return !!schema && isRecord(settlement) && matchesReadSchema(settlement, schema, schemas) &&
      settlement.settlement_id === id && validSettlementCommit(settlement) && cutCoversSubject(watermark, settlement);
  }
  const time = receipt.logical_time_ms;
  if (typeof time !== "number" || !Number.isSafeInteger(time) || time < 0 || time > (watermark.logical_time_ms ?? -1)) return false;
  if (field === "subject_id") return id === "clock";
  const { right, ticket, listing } = receipt;
  if (!isRecord(right) || !matchesReadSchema(right, schemas.FixtureRight, schemas)) return false;
  if (field === "right_id") {
    return isRecord(ticket) && matchesReadSchema(ticket, schemas.FixtureTicket, schemas) &&
      ticket.right_id === id && right.right_id === id;
  }
  if (!isRecord(listing) || !matchesReadSchema(listing, schemas.FixtureListing, schemas) ||
      listing.right_id !== right.right_id || !validListingFacts(listing) || !cutCoversSubject(watermark, listing)) return false;
  // The gate validates the signed cut against the absolute receipt position for any same-source read.
  if (field === "transfer_id") return transferFitsCut(watermark, listing, id, time) && validRecoveredTransfer(receipt, listing, id);
  // A released hold ID is absent from the post-write listing. The gate correlates it in the request digest.
  return listing[field] === id || (op === "release_hold" && listing[field] === null);
}

function matchesPoint(request: Exclude<ResaleReadRequest<FixtureResaleRead>, { query: "get_operation_recovery" }>,
  watermark: ResaleReadWatermark, body: Record<string, unknown>): boolean {
  if (watermark.source !== (request.query === "get_settlement" ? "settlement" : "resale")) return false;
  const minimum = request.input.minimum_watermark;
  if (minimum && (minimum.source !== watermark.source || minimum.generation !== watermark.generation ||
      minimum.journal_entries > watermark.journal_entries ||
      (minimum.logical_time_ms ?? 0) > (watermark.logical_time_ms ?? 0))) return false;

  switch (request.query) {
    case "get_listing":
      return body.listing_id === request.input.listing_id && validListingFacts(body) && cutCoversSubject(watermark, body) &&
        (body.seller_role === request.input.actor || (body.ownership_transferred === true && body.holder_role === request.input.actor));
    case "get_right":
      return isRecord(body.right) && body.right.right_id === request.input.right_id && body.right.holder_role === request.input.actor &&
        isRecord(body.ticket) && body.ticket.right_id === body.right.right_id && body.ticket.version === body.right.version &&
        body.ticket.holder_role === body.right.holder_role && body.ticket.active_listing_id === body.right.listing_id;
    case "get_presentation": {
      const { right, presentation } = body;
      const { actor, right_id, version, holder_role } = request.input;
      if (!isRecord(right) || !isRecord(presentation)) return false;
      const matchesCurrentRight = right.state === "ACTIVE" && right.listing_id === null &&
        right.version === version && right.holder_role === holder_role;
      return right.right_id === right_id && right.holder_role === actor && presentation.right_id === right_id &&
        presentation.version === version && presentation.holder_role === holder_role &&
        presentation.current_version === right.version && presentation.current_holder_role === right.holder_role &&
        presentation.matches_current_right === matchesCurrentRight;
    }
    case "list_open_listings":
      return Array.isArray(body.entries) && body.entries.length <= (request.input.limit ?? 20) &&
        body.entries.every(entry => entry.phase === "LISTED" && entry.expired === false) &&
        body.truncated === (body.next_cursor !== null);
    case "get_settlement":
      return validSettlementCommit(body) && cutCoversSubject(watermark, body) && (body.trade_id === request.input.listing_id ||
        (request.input.listing_id === "listing-A" && body.settlement_id === "settle-resale" && body.trade_id === "trade-resale-A"));
  }
}

function sendDirectRead(url: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const requestHeaders: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => { requestHeaders[name] = value; });
    // A per-request agent connects directly, independent of Node's global proxy settings.
    const req = httpRequest(url, {
      agent: false,
      method: init.method,
      headers: requestHeaders,
      signal: init.signal ?? undefined,
    }, res => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 599) {
        res.destroy();
        reject(new Error("Invalid integration gate HTTP status."));
        return;
      }
      const headers = new Headers();
      for (const [name, values] of Object.entries(res.headersDistinct)) {
        for (const value of values ?? []) headers.append(name, value);
      }
      // Response requires a null body for these statuses.
      if (status === 204 || status === 205 || status === 304) {
        res.destroy();
        resolve(new Response(null, { status, headers }));
        return;
      }
      const body = Readable.toWeb(res, {
        strategy: { highWaterMark: res.readableHighWaterMark, size: (chunk: Uint8Array) => chunk.byteLength },
      }) as ReadableStream<Uint8Array>;
      resolve(new Response(body, { status, headers }));
    });
    req.once("error", reject);
    req.end(typeof init.body === "string" ? init.body : undefined);
  });
}

export async function dispatchResaleRead<Q extends FixtureResaleRead>(
  request: ResaleReadRequest<Q>, exchange: Exchange, attempts?: ResaleRecoveryAttempts,
): Promise<ResaleReadResult<Q>> {
  const query = request.query;
  if (!Object.hasOwn(RESALE_READ_PATHS, query)) throw new ProtocolError("Resale read route is outside the reviewed grant.", "NOT_BOUND");
  const pin = qualifiedDocument();
  const path = RESALE_READ_PATHS[query];
  const operation = pin.paths[path]?.post;
  if (!operation || operation.operationId !== query || operation.requestBody.required !== true ||
      operation["x-kix-transport"] !== "integration-gate" || operation["x-kix-production-endpoint"] !== false) {
    throw new ProtocolError("Resale read route differs from the pinned POST contract.", "NOT_BOUND");
  }
  const { input, serialized } = parseReadInput(request.input, schemaOf(operation.requestBody), pin.components.schemas);

  const response = await exchange(path, {
    method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: serialized,
  }, sendDirectRead);
  const { status, body, trace } = response;
  enforceRemotePayloadGuards(body, true);
  scanFsmReceipt(body);
  const contract = operation.responses[status];
  if (!contract || !isRecord(body) || !matchesReadSchema(body, schemaOf(contract), pin.components.schemas)) invalidResponse(trace);
  if (status !== 200) return { kind: "REFUSED", query, status, error: body.error, retry_granted: false } as ResaleReadResult<Q>;

  if (body.status !== "UNKNOWN") {
    const content = body.body as Record<string, unknown>;
    const watermark = body.accepted_through as ResaleReadWatermark;
    const digest = sha256Hex(`{"input":${serialized},"query":${JSON.stringify(query)}}`);
    const dispatched = { query, input } as ResaleReadRequest<FixtureResaleRead>;
    if (!Number.isSafeInteger(watermark.journal_entries) ||
        (watermark.logical_time_ms !== undefined && !Number.isSafeInteger(watermark.logical_time_ms)) ||
        body.query_digest !== digest || !(dispatched.query === "get_operation_recovery"
      ? validRecovery(pin, dispatched.input, watermark, content, attempts)
      : matchesPoint(dispatched, watermark, content))) invalidResponse(trace);
    if (dispatched.query !== "get_operation_recovery" || content.status === "CUT_AVAILABLE") {
      attempts?.observePosition(watermark);
    }
  }
  return { kind: "FIXTURE_ONLY", query, source: "integration-gate", observation: body } as ResaleReadResult<Q>;
}
