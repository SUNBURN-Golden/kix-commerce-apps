import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import fsmRaw from "../vendor/commerce-journey/docs/contracts/openapi/fsm-command-contract.json?raw";
import type { commandFor, FixtureStep } from "./commerce-journey-command.js";
import manifestRaw from "../vendor/kix-sdk-0/compat/manifests/manifest.commerce-resale-read-transport-1.json?raw";
import sidecarRaw from "../vendor/kix-sdk-0/compat/manifests/manifest.commerce-resale-read-transport-1.json.sha256?raw";
import profileRaw from "../vendor/kix-sdk-0/compat/profiles/commerce-resale-read-transport-1.profile.json?raw";
import { canonicalStringify } from "#kix-sdk-0/jsonschema";
import { FSM_BASE_KEYS, FSM_COMMANDS } from "./commerce-journey-fixture.js";
import { scanFsmReceipt, verifyFsmReceipt } from "./commerce-journey-receipts.js";
import { OPENAPI_INTEGRATION_GATE_PIN, readPinnedIntegrationGateDocument } from "./integration-gate-pin.js";
import { OPENAPI_CONTRACT_PIN } from "./openapi-contract-pin.js";
import { enforceRemotePayloadGuards } from "./payload-guards.js";
import { isRecord } from "./record.js";
import type {
  FixtureResaleRead, ResaleReadInputs, ResaleReadRequest, ResaleReadResult, ResaleReadWatermark,
} from "./resale-market-reads.js";
import { RESALE_READ_PATHS } from "./resale-read-paths.js";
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

type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  allOf?: Schema[];
  oneOf?: Schema[];
  if?: Schema;
  then?: Schema;
  else?: Schema;
  not?: Schema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: Schema;
  maxItems?: number;
};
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

const jsonType = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const schemaOf = (content: Content) => content.content["application/json"].schema;

/** Validates the OpenAPI read schema vocabulary, including conditional watermark fields. */
function matches(value: unknown, schema: Schema, components: Record<string, Schema>): boolean {
  const check = (child: Schema) => matches(value, child, components);
  if (schema.$ref !== undefined) {
    const name = /^#\/components\/schemas\/(\w+)$/.exec(schema.$ref)?.[1];
    const referenced = name && Object.hasOwn(components, name) ? components[name] : undefined;
    if (!referenced || !check(referenced)) return false;
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type && ![schema.type].flat().some(type =>
    type === "integer" ? Number.isSafeInteger(value) : type === jsonType(value))) return false;
  if (schema.allOf && !schema.allOf.every(check)) return false;
  if (schema.oneOf && schema.oneOf.filter(check).length !== 1) return false;
  if (schema.not && check(schema.not)) return false;
  if (schema.if) {
    const condition = check(schema.if) ? schema.then : schema.else;
    if (condition && !check(condition)) return false;
  }
  if (isRecord(value)) {
    if (schema.required?.some(key => !Object.hasOwn(value, key))) return false;
    return Object.entries(value).every(([key, child]) => {
      const property = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      return property ? matches(child, property, components) : schema.additionalProperties !== false;
    });
  }
  if (typeof value === "string") {
    // In Unicode mode this range matches only unpaired surrogates.
    const length = [...value].length;
    return !/[\uD800-\uDFFF]/u.test(value) && length >= (schema.minLength ?? 0) && length <= (schema.maxLength ?? Infinity) &&
      (schema.pattern === undefined || new RegExp(schema.pattern, "u").test(value));
  }
  if (typeof value === "number") return value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  if (Array.isArray(value)) {
    const { items } = schema;
    return value.length <= (schema.maxItems ?? Infinity) && (!items || value.every(child => matches(child, items, components)));
  }
  return true;
}

function invalidResponse(trace: { requestId: string; correlationId: string }): never {
  throw new ProtocolError("Integration gate returned an invalid or miscorrelated resale read.", "GATE_STATUS", trace);
}

function hasSurroundingWhitespace(id: string): boolean {
  const first = id.charCodeAt(0);
  const last = id.charCodeAt(id.length - 1);
  // The producer's str.strip() also treats the four C0 separators as whitespace.
  return /^\p{White_Space}|\p{White_Space}$/u.test(id) ||
    (first >= 0x1c && first <= 0x1f) || (last >= 0x1c && last <= 0x1f);
}

type Recovery = ResaleReadInputs["get_operation_recovery"];
type QualifiedCommand = ReturnType<typeof commandFor>;
type ObservedWrite = { step: FixtureStep; command: QualifiedCommand; trace: string; receiptDigest?: string };
type FsmRoute = { machine: string; op: string; subject_field: string };
let fsm: Record<string, FsmRoute> | undefined;

function verifyFsmCatalogue() {
  if (sha256Hex(fsmRaw) !== OPENAPI_INTEGRATION_GATE_PIN.fsmSourceSha256) {
    throw new ProtocolError("Recovery subject catalogue differs from the pinned FSM source.", "NOT_BOUND");
  }
  fsm = JSON.parse(fsmRaw).commands as Record<string, FsmRoute>;
}

/** Remembers only HTTP journey attempts admitted by the existing write qualification. */
export class ResaleRecoveryAttempts {
  private readonly attempts: ObservedWrite[] = [];

  begin(step: FixtureStep, command: QualifiedCommand) {
    let attempt: ObservedWrite | undefined;
    return {
      dispatch: (trace: string) => {
        if (!command.action.startsWith("resale_") && !command.action.startsWith("settlement_")) return;
        attempt = { step, command, trace };
        this.attempts.push(attempt);
        if (this.attempts.length > 128) this.attempts.shift();
      },
      confirmed: (receipt: unknown) => { if (attempt) attempt.receiptDigest = sha256Hex(canonicalStringify(receipt)); },
    };
  }

  matches(input: Recovery, receipt: Record<string, unknown>): boolean {
    const candidates = this.attempts.filter(({ command, trace }) =>
      input.operation_id !== undefined ? command.operationId === input.operation_id : trace === input.trace_id);
    const [attempt] = candidates;
    if (attempt === undefined) return true;
    const { step, command } = attempt;
    if (command.actor !== input.actor || command.action !== input.subject.action ||
        command.body[input.subject.field] !== input.subject.id) return false;
    try {
      // The gate retains first acceptance for an identity repeated with the same wire body.
      const identity = (write: QualifiedCommand) =>
        canonicalStringify([write.operationId, write.actor, write.action, write.body]);
      const firstIdentity = identity(command);
      if (candidates.slice(1).some(candidate => identity(candidate.command) !== firstIdentity)) return false;
      verifyFsmReceipt(receipt, step, command.action, command.body, command.expectation);
      const digest = sha256Hex(canonicalStringify(receipt));
      return candidates.every(({ receiptDigest }) => receiptDigest === undefined || receiptDigest === digest);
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

/** The gate correlates actor and attempt identity. Check the receipt's published subject and first-acceptance shape. */
function validRecovery(input: Recovery, watermark: ResaleReadWatermark, body: Record<string, unknown>, attempts?: ResaleRecoveryAttempts) {
  const route = recoverableSource(input.subject);
  if (!route || watermark.source !== route.source) return false;
  if (body.status === "CUT_AVAILABLE") return input.request_cut === true;
  const receipt = body.receipt;
  if (!input.through || canonicalStringify(watermark) !== canonicalStringify(input.through) || !isRecord(receipt)) return false;
  const { source, op } = route;
  const action = input.subject.action;
  const base = FSM_BASE_KEYS[source];
  const known = Object.hasOwn(FSM_COMMANDS, action) ? FSM_COMMANDS[action as keyof typeof FSM_COMMANDS] : undefined;
  const keys = [...base, ...(known?.[1] ?? [])];
  if ((known && Object.keys(receipt).length !== keys.length) || !keys.every(key => Object.hasOwn(receipt, key)) ||
      receipt.duplicate !== false || receipt.applied !== op ||
      receipt.provenance !== (source === "resale" ? "MOCK_GATE_ONLY" : "MOCK_SETTLEMENT_ONLY") ||
      receipt.funds_executed !== false || receipt.external_payment !== "UNSUPPORTED" ||
      (attempts && !attempts.matches(input, receipt))) return false;
  const { field, id } = input.subject;
  const section = source === "settlement" ? receipt.settlement :
    field === "transfer_id" ? receipt.evidence : field === "right_id" ? receipt.ticket : receipt.listing;
  return field === "subject_id"
    ? id === "clock" && typeof receipt.logical_time_ms === "number" && receipt.logical_time_ms <= (watermark.logical_time_ms ?? -1)
    // A released hold ID is absent from the post-write listing. The gate correlates it in the request digest.
    : isRecord(section) && (section[field] === id || (op === "release_hold" && section[field] === null));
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
      return body.listing_id === request.input.listing_id &&
        (body.seller_role === request.input.actor || (body.ownership_transferred === true && body.holder_role === request.input.actor)) &&
        ((body.settlement_id === null) === (body.settlement_gate === "UNBOUND"));
    case "get_right":
      return isRecord(body.right) && body.right.right_id === request.input.right_id && body.right.holder_role === request.input.actor &&
        isRecord(body.ticket) && body.ticket.right_id === body.right.right_id && body.ticket.version === body.right.version &&
        body.ticket.holder_role === body.right.holder_role && body.ticket.active_listing_id === body.right.listing_id;
    case "get_presentation":
      return isRecord(body.right) && body.right.right_id === request.input.right_id && body.right.holder_role === request.input.actor &&
        isRecord(body.presentation) && body.presentation.right_id === request.input.right_id &&
        body.presentation.version === request.input.version && body.presentation.holder_role === request.input.holder_role &&
        body.presentation.current_version === body.right.version && body.presentation.current_holder_role === body.right.holder_role;
    case "list_open_listings":
      return Array.isArray(body.entries) && body.entries.length <= (request.input.limit ?? 20) &&
        body.entries.every(entry => entry.phase === "LISTED" && entry.expired === false) &&
        body.truncated === (body.next_cursor !== null);
    case "get_settlement":
      return body.trade_id === request.input.listing_id ||
        (request.input.listing_id === "listing-A" && body.settlement_id === "settle-resale" && body.trade_id === "trade-resale-A");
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
  let serialized: string;
  let input: ResaleReadInputs[Q];
  try {
    const requestSchema = schemaOf(operation.requestBody);
    serialized = canonicalStringify(request.input);
    input = JSON.parse(serialized);
    if (!matches(input, requestSchema, pin.components.schemas)) throw new Error("schema");
    const { actor, listing_id, right_id, holder_role, operation_id, trace_id, subject } = input as
      Partial<ResaleReadInputs["get_listing"] & ResaleReadInputs["get_presentation"]> &
      Partial<ResaleReadInputs["get_operation_recovery"]>;
    if ([actor, listing_id, right_id, holder_role, operation_id, trace_id, ...Object.values(subject ?? {})]
      .some(id => id !== undefined && hasSurroundingWhitespace(id))) throw new Error("identifier");
  } catch {
    throw new ProtocolError("Resale read input differs from the published request schema.", "READ_REQUEST_INVALID");
  }

  const response = await exchange(path, {
    method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: serialized,
  }, sendDirectRead);
  const { status, body, trace } = response;
  enforceRemotePayloadGuards(body, true);
  scanFsmReceipt(body);
  const contract = operation.responses[status];
  if (!contract || !isRecord(body) || !matches(body, schemaOf(contract), pin.components.schemas)) invalidResponse(trace);
  if (status !== 200) return { kind: "REFUSED", query, status, error: body.error, retry_granted: false } as ResaleReadResult<Q>;

  if (body.status !== "UNKNOWN") {
    const content = body.body as Record<string, unknown>;
    const watermark = body.accepted_through as ResaleReadWatermark;
    // serialized is canonical JSON from the exact detached object being sent.
    const digest = sha256Hex(canonicalStringify({ query, input }));
    const dispatched = { query, input } as ResaleReadRequest<FixtureResaleRead>;
    if (body.query_digest !== digest || !(dispatched.query === "get_operation_recovery"
      ? validRecovery(dispatched.input, watermark, content, attempts)
      : matchesPoint(dispatched, watermark, content))) invalidResponse(trace);
  }
  return { kind: "FIXTURE_ONLY", query, source: "integration-gate", observation: body } as ResaleReadResult<Q>;
}
