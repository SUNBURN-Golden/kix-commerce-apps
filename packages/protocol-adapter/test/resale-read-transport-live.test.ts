import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalStringify } from "#kix-sdk-0/jsonschema";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_ACTOR } from "../src/commerce-journey-command.js";
import { CommerceJourney } from "../src/commerce-journey.js";
import { echoIntegrationGateHeaders, HttpProtocolAdapter } from "../src/http-adapter.js";
import type { FixtureResaleRead, ResaleReadBodies, ResaleReadResult, ResaleReadWatermark } from "../src/resale-market-reads.js";
import { ResaleJourney } from "../src/resale-journey.js";
import { RESALE_READ_PATHS } from "../src/resale-read-paths.js";
import { journeyFor } from "./support/commerce-journey.js";
import { assertReviewedCheckout, protocolRoot, REVIEWED_GATE_RUNS, startGate, stopGate } from "./support/reviewed-gate.js";
import { fixtureJourney, orderedActions, through } from "./support/resale-journey.js";

const list = { query: "list_open_listings", input: { actor: "viewer-🎫", limit: 1 } } as const;
const subject = { action: "resale_accept_resale", field: "transfer_id", id: "transfer-1" };
const unknown = { status: "UNKNOWN", retry_granted: false };

function observed<Q extends FixtureResaleRead>(result: ResaleReadResult<Q>) {
  expect(result.kind).toBe("FIXTURE_ONLY");
  if (result.kind !== "FIXTURE_ONLY" || !("body" in result.observation)) throw new Error("Expected fixture envelope");
  return result.observation as { accepted_through: ResaleReadWatermark; body: ResaleReadBodies[Q] };
}

describe.skipIf(!REVIEWED_GATE_RUNS)("resale reads from the exact reviewed loopback gate", () => {
  let root: string;
  let child: ChildProcess | undefined;
  beforeAll(() => { root = protocolRoot(); assertReviewedCheckout(root); });
  afterEach(async () => { await stopGate(child); child = undefined; });

  async function open(port = "0") {
    const gate = await startGate(root, [], ["-m", "integration_gate", "--port", port]);
    child = gate.child;
    return gate.baseUrl;
  }

  it("observes open listing pages, holder scope, stale presentation, and historical unbound settlement", async () => {
    const base = await open();
    const send = vi.fn(fetch);
    const adapter = new HttpProtocolAdapter(base, send);
    const market = fixtureJourney(adapter);
    await through(market, "market-list");
    const booking = journeyFor("resale", adapter);
    while (booking.state().confirmed !== "list-A") {
      const next = booking.state().next;
      if (!next) throw new Error("Missing qualified listing setup");
      expect(await booking.run(next), next).toMatchObject({ kind: "CONFIRMED" });
    }
    const page = observed<"list_open_listings">(await adapter.readResale(list));
    expect(page.body).toMatchObject({ entries: [{ listing_id: "list-1", phase: "LISTED", expired: false }], next_cursor: expect.any(String), truncated: true });
    const next = { ...list.input, cursor: page.body.next_cursor!, minimum_watermark: page.accepted_through };
    await expect(adapter.readResale({ query: list.query, input: next })).resolves.toMatchObject({
      observation: { body: { entries: [{ listing_id: "listing-A" }], next_cursor: null, truncated: false } },
    });
    await expect(adapter.readResale({ query: list.query, input: { ...next, actor: "different-viewer" } })).resolves.toMatchObject({
      kind: "REFUSED", status: 422, error: "READ_CURSOR_REFUSED",
    });
    await expect(adapter.readResale({ query: list.query, input: { ...list.input, minimum_watermark: {
      ...page.accepted_through, token: "0".repeat(64),
    } } })).resolves.toMatchObject({ kind: "REFUSED", status: 422, error: "READ_WATERMARK_UNMET" });

    const listing = { query: "get_listing", input: { actor: "buyer-1", listing_id: "list-1" } } as const;
    async function rejectListing(actor: string, contradiction: Record<string, unknown>) {
      send.mockImplementationOnce(async (url, init) => {
        const response = await fetch(url, init);
        expect(response.status).toBe(200);
        const envelope = await response.json();
        return Response.json({ ...envelope, body: { ...envelope.body, ...contradiction } }, { headers: echoIntegrationGateHeaders(init) });
      });
      const callCount = send.mock.calls.length;
      await expect(adapter.readResale({ ...listing, input: { ...listing.input, actor } }))
        .rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(send.mock.calls).toHaveLength(callCount + 1);
    }
    await expect(adapter.readResale(listing)).resolves.toMatchObject({
      observation: { body: { phase: "LISTED", payment_ref: null, ownership_transferred: false, settlement_id: null, settlement_gate: "UNBOUND" } },
    });
    await rejectListing("buyer-1", { phase: "SETTLED" });
    await rejectListing("buyer-1", { phase: "CANCELLED" });
    await rejectListing("buyer-1", { terminal: true });
    await rejectListing("buyer-1", { phase: "CANCELLED", terminal: true });
    await market.run("market-hold");
    await expect(adapter.readResale(listing)).resolves.toMatchObject({ observation: { body: { phase: "BUY_HELD" } } });
    await expect(adapter.readResale({ ...listing, input: { ...listing.input, actor: "buyer-2" } })).resolves.toMatchObject({ kind: "REFUSED", error: "NOT_FOUND" });
    await expect(adapter.readResale({ query: list.query, input: next })).resolves.toMatchObject({ kind: "REFUSED", error: "READ_CURSOR_REFUSED" });
    await market.run("market-pay");
    await expect(adapter.readResale(listing)).resolves.toMatchObject({
      observation: { body: { phase: "PAYMENT_NOTED", payment_ref: "cd".repeat(32), ownership_transferred: false } },
    });
    for (const payment_ref of [null, "", "CD".repeat(32)]) await rejectListing("buyer-1", { payment_ref });
    await rejectListing("buyer-1", {
      settlement_id: "settle-false", settlement_gate: "MOCK_COMMIT_OBSERVED", mock_settlement_commit_observed: true,
    });
    await market.run("market-accept");
    await expect(adapter.readResale({ ...listing, input: { ...listing.input, actor: "buyer-2" } })).resolves.toMatchObject({
      observation: { body: { phase: "TRANSFERRED", ownership_transferred: true, settlement_id: null, settlement_gate: "UNBOUND" } },
    });
    for (const { actor, contradiction } of [
      { actor: "buyer-2", contradiction: { phase: "LISTED" } },
      { actor: "buyer-1", contradiction: { ownership_transferred: false } },
      { actor: "buyer-2", contradiction: { transfer_id: null } },
      { actor: "buyer-2", contradiction: { payment_ref: null } },
      { actor: "buyer-2", contradiction: { payment_ref: "", transfer_id: "" } },
      { actor: "buyer-2", contradiction: { transfer_id: "" } },
      { actor: "buyer-2", contradiction: { transfer_id: " transfer-1" } },
      { actor: "buyer-2", contradiction: { transfer_id: "x".repeat(101) } },
      { actor: "buyer-2", contradiction: { phase: "CLOSED", terminal: true, transfer_id: null, payment_ref: null } },
      { actor: "buyer-2", contradiction: { version_after: 1 } },
    ]) await rejectListing(actor, contradiction);
    const point = { actor: "buyer-2", right_id: "issue-1" };
    await expect(adapter.readResale({ query: "get_right", input: point })).resolves.toMatchObject({
      observation: { body: { right: { holder_role: "buyer-2", version: 2, listing_id: null }, ticket: { active_listing_id: null } } },
    });
    await expect(adapter.readResale({ query: "get_right", input: { ...point, actor: "buyer-1" } })).resolves.toMatchObject({ kind: "REFUSED", error: "NOT_FOUND" });
    for (const [holder_role, version, matches] of [
      ["buyer-1", 1, false], ["buyer-2", 0, false], ["buyer-2", 101, false], ["buyer-2", 2, true],
      ["buyer-2", 2 ** 53, false], ["buyer-2", 2 ** 80, false], ["buyer-2", Number.MAX_VALUE, false],
    ] as const) {
      await expect(adapter.readResale({ query: "get_presentation", input: { ...point, holder_role, version } })).resolves.toMatchObject({
        observation: { body: { presentation: { version, matches_current_right: matches } } },
      });
    }
    await expect(adapter.readResale({ query: "get_settlement", input: { listing_id: "list-1", actor: "organizer" } })).resolves.toEqual({
      kind: "REFUSED", query: "get_settlement", status: 404, error: "NOT_FOUND", retry_granted: false,
    });
    for (const [url, init] of send.mock.calls) {
      expect(init).toMatchObject({ method: "POST", redirect: "manual" });
      expect(new Headers(init?.headers).has("Idempotency-Key")).toBe(false);
      expect([base + "/x-kix-contract-only/local-call", ...Object.values(RESALE_READ_PATHS).map(path => base + path)]).toContain(url);
    }
  });

  it("observes a genuine cancellation as terminal and detached", async () => {
    const adapter = new HttpProtocolAdapter(await open());
    const market = fixtureJourney(adapter);
    await through(market, "market-list");
    expect(await market.run("market-cancel")).toMatchObject({ kind: "CONFIRMED" });
    await expect(adapter.readResale({ query: "get_listing", input: { actor: "buyer-1", listing_id: "list-1" } })).resolves.toMatchObject({
      observation: { body: { phase: "CANCELLED", terminal: true, attached: false, expired: false } },
    });
  });

  it("reads captured and committed settlement through the exact qualified booking resale association", async () => {
    const send = vi.fn(fetch);
    const adapter = new HttpProtocolAdapter(await open(), send);
    const booking = journeyFor("resale", adapter);
    const settlement = { query: "get_settlement", input: { listing_id: "listing-A", actor: "organizer-1" } } as const;
    async function rejectSettlement(contradiction: Record<string, unknown>) {
      send.mockImplementationOnce(async (url, init) => {
        const response = await fetch(url, init);
        expect(response.status).toBe(200);
        const envelope = await response.json();
        return Response.json({ ...envelope, body: { ...envelope.body, ...contradiction } }, { headers: echoIntegrationGateHeaders(init) });
      });
      const callCount = send.mock.calls.length;
      await expect(adapter.readResale(settlement)).rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(send.mock.calls).toHaveLength(callCount + 1);
    }
    while (booking.state().confirmed !== "accept-A") {
      const { next, decline } = booking.state();
      if (decline) expect(await booking.run(decline)).toMatchObject({ kind: "REJECTED" });
      if (!next) throw new Error("Missing qualified settlement setup");
      const outcome = await booking.run(next);
      if (outcome?.kind !== "CONFIRMED") throw new Error(`Missing qualified receipt for ${next}`);
      if (next === "settle-resale-initiate") {
        const query = "get_operation_recovery";
        const input = {
          actor: FIXTURE_ACTOR, operation_id: outcome.operationId,
          subject: { action: "settlement_initiate", field: "settlement_id", id: "settle-resale" },
        };
        const cut = observed<typeof query>(await adapter.readResale({ query, input: { ...input, request_cut: true } }));
        expect(cut.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
        expect(cut.accepted_through).toMatchObject({ source: "settlement", journal_entries: 1 });
        await expect(adapter.readResale({ query, input: { ...input, through: cut.accepted_through } })).resolves.toMatchObject({
          observation: { body: { status: "ACCEPTED", retry_granted: false, receipt: {
            applied: "initiate", duplicate: false, effect: null, settlement: { settlement_id: "settle-resale", phase: "INITIATED" },
          } } },
        });
      }
      if (next === "bind-resale") {
        await expect(adapter.readResale(settlement)).resolves.toMatchObject({
          observation: { body: { phase: "CAPTURED", trade_id: "trade-resale-A", settlement_id: "settle-resale", commit_movement_id: null } },
        });
        await rejectSettlement({ phase: "COMMITTED" });
        await rejectSettlement({ commit_movement_id: "mv-resale" });
        await expect(adapter.readResale({ query: "get_listing", input: { listing_id: "listing-A", actor: "buyer-A" } })).resolves.toMatchObject({
          observation: { body: { settlement_gate: "BOUND", mock_settlement_commit_observed: false } },
        });
      }
    }
    await expect(adapter.readResale({ query: "get_listing", input: { listing_id: "listing-A", actor: "buyer-B" } })).resolves.toMatchObject({
      observation: { body: { phase: "TRANSFERRED", settlement_id: "settle-resale", settlement_gate: "MOCK_COMMIT_OBSERVED" } },
    });
    for (const actor of ["organizer-1", "buyer-B"]) await expect(adapter.readResale({ ...settlement, input: { ...settlement.input, actor } })).resolves.toMatchObject({
      observation: { body: { phase: "COMMITTED", trade_id: "trade-resale-A", settlement_id: "settle-resale", commit_movement_id: "mv-resale", funds_executed: false } },
    });
    for (const commit_movement_id of [null, "", " mv-resale"]) await rejectSettlement({ commit_movement_id });
    await expect(adapter.readResale({ ...settlement, input: { ...settlement.input, actor: "buyer-A" } })).resolves.toMatchObject({ kind: "REFUSED", error: "NOT_FOUND" });
  });

  it.each([false, true])("recovers a lost reply by both original selectors with an extra clock entry: %s", async extraClock => {
    const base = await open();
    let firstReceipt: Record<string, unknown> | undefined;
    let trace_id: string | null = null;
    const send = vi.fn<typeof fetch>(async (url, init) => {
      const response = await fetch(url, init);
      if (String(url).endsWith("/local-call") && JSON.parse(String(init?.body)).action === subject.action) {
        firstReceipt = await response.json();
        trace_id = new Headers(init?.headers).get("X-Request-Id");
        throw new Error("Lost reply after acceptance");
      }
      return response;
    });
    const adapter = new HttpProtocolAdapter(base, send);
    const journey = fixtureJourney(adapter);
    const observer = new HttpProtocolAdapter(base);
    const empty = observed<"list_open_listings">(await observer.readResale(list)).accepted_through;
    expect(empty.journal_entries).toBe(0);
    await through(journey, "market-pay");
    if (extraClock) {
      const booking = new CommerceJourney("resale", observer, step => ({
        operationId: `extra-${step}`, idempotencyKey: `key-extra-${step}`,
      }));
      while (booking.state().confirmed !== "resale-clock") {
        const next = booking.state().next;
        if (!next) throw new Error("Missing qualified clock setup");
        expect(await booking.run(next), next).toMatchObject({ kind: "CONFIRMED" });
      }
    }
    const stale = observed<"list_open_listings">(await adapter.readResale(list)).accepted_through;
    expect(stale.journal_entries).toBe(extraClock ? 6 : 5);
    const outcome = await journey.run("market-accept");
    expect(outcome).toMatchObject({ kind: "UNKNOWN", requestId: trace_id });
    if (!outcome || !trace_id || !firstReceipt) throw new Error("Missing acceptance trace or receipt");
    const frozen = journey.state();
    const query = "get_operation_recovery";
    const identity = { actor: FIXTURE_ACTOR, subject, operation_id: outcome.operationId };
    const cut = observed<typeof query>(await adapter.readResale({ query, input: { ...identity, request_cut: true } }));
    expect(cut.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
    expect(cut.accepted_through).toMatchObject({
      generation: stale.generation, journal_entries: stale.journal_entries + 1, logical_time_ms: stale.logical_time_ms,
    });
    expect(firstReceipt).toMatchObject({ logical_time_ms: stale.logical_time_ms, listing: { accepted_entries: 4 } });
    const independentReader = new HttpProtocolAdapter(base, send);
    for (const selector of [{ operation_id: outcome.operationId }, { trace_id }]) {
      const input = { actor: FIXTURE_ACTOR, subject, ...selector, through: stale };
      for (const reader of [adapter, independentReader]) {
        const callCount = send.mock.calls.length;
        await expect(reader.readResale({ query, input })).resolves.toMatchObject({ observation: unknown });
        expect(send.mock.calls).toHaveLength(callCount + 1);
      }
    }
    const substitutions: { reader: HttpProtocolAdapter; selector: { trace_id: string } | { operation_id: string } }[] = [
      { reader: adapter, selector: { trace_id } },
    ];
    // A cut at five excludes this receipt even for readers with no recorded dispatch.
    // KIX owner decision 2026-12-04 (option 2): the six-entry case is characterized
    // below as the documented KNOWN RESIDUAL in
    // docs/kix-pin-621f2e2-resale-read-apps-bind.md, deferred to a later protocol
    // revision; there is no independent-substitution detector in this delivery.
    if (!extraClock) substitutions.push(
      { reader: new HttpProtocolAdapter(base, send), selector: { trace_id } },
      { reader: new HttpProtocolAdapter(base, send), selector: { operation_id: outcome.operationId } },
    );
    for (const { reader, selector } of substitutions) {
      const input = { actor: FIXTURE_ACTOR, subject, ...selector, through: stale };
      send.mockImplementationOnce((_url, init) => Promise.resolve(Response.json({
        read_schema_version: "0.1", fixture_mode: "REFERENCE_IN_MEMORY",
        query_digest: createHash("sha256").update(canonicalStringify({ query, input })).digest("hex"),
        accepted_through: stale, body: { status: "ACCEPTED", retry_granted: false, receipt: firstReceipt },
      }, { headers: echoIntegrationGateHeaders(init) })));
      const callCount = send.mock.calls.length;
      await expect(reader.readResale({ query, input })).rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(send.mock.calls).toHaveLength(callCount + 1);
    }
    for (const input of [
      { ...identity, through: empty },
      { ...identity, through: cut.accepted_through, actor: "wrong-actor" },
      { ...identity, through: cut.accepted_through, subject: { ...subject, id: "wrong-transfer" } },
      { ...identity, through: cut.accepted_through, operation_id: "wrong-operation" },
    ]) await expect(adapter.readResale({ query, input })).resolves.toMatchObject({ observation: unknown });
    for (const selector of [{ operation_id: outcome.operationId }, { trace_id }]) {
      const accepted = observed<typeof query>(await independentReader.readResale({
        query, input: { actor: FIXTURE_ACTOR, subject, ...selector, through: cut.accepted_through },
      }));
      expect(accepted.accepted_through).toEqual(cut.accepted_through);
      expect(accepted.body).toEqual({ status: "ACCEPTED", retry_granted: false, receipt: firstReceipt });
    }

    // KIX owner decision 2026-12-04 (option 2): this is the documented KNOWN
    // RESIDUAL, not an additional acceptance path. With the sixth entry being the
    // extra clock write, a fresh reader cannot distinguish the six-entry
    // pre-transfer cut from a covering cut for the seventh-entry transfer. The
    // gate still returns UNKNOWN for the genuine receipt through that cut; only a
    // substituted, otherwise-consistent reply reaches this adapter path.
    if (extraClock) {
      for (const selector of [{ operation_id: outcome.operationId }, { trace_id }]) {
        const input = { actor: FIXTURE_ACTOR, subject, ...selector, through: stale };
        send.mockImplementationOnce((_url, init) => Promise.resolve(Response.json({
          read_schema_version: "0.1", fixture_mode: "REFERENCE_IN_MEMORY",
          query_digest: createHash("sha256").update(canonicalStringify({ query, input })).digest("hex"),
          accepted_through: stale, body: { status: "ACCEPTED", retry_granted: false, receipt: firstReceipt },
        }, { headers: echoIntegrationGateHeaders(init) })));
        const callCount = send.mock.calls.length;
        await expect(new HttpProtocolAdapter(base, send).readResale({ query, input })).resolves.toMatchObject({
          observation: { body: { status: "ACCEPTED", receipt: firstReceipt } },
        });
        expect(send.mock.calls).toHaveLength(callCount + 1);
      }
    }

    const accepted = (receipt: Record<string, unknown>) => ({ status: "ACCEPTED", retry_granted: false, receipt });
    const coveringCut = cut.accepted_through;
    const short = { ...coveringCut, journal_entries: 1 };
    const cases = [
      { label: "accepted through an empty journal", through: empty, body: accepted(firstReceipt) },
      { label: "cut available through an empty journal", through: empty, body: cut.body },
      { label: "cut below the subject journal count", through: short, body: accepted(firstReceipt) },
      { label: "null listing and right", through: coveringCut,
        body: accepted({ ...firstReceipt, listing: null, right: null, evidence: { transfer_id: subject.id } }) },
      { label: "transfer ID with no other evidence", through: coveringCut,
        body: accepted({ ...firstReceipt, evidence: { transfer_id: subject.id } }) },
      { label: "receipt newer than the cut", through: coveringCut,
        body: accepted({ ...firstReceipt, logical_time_ms: (coveringCut.logical_time_ms ?? 0) + 1 }) },
    ];
    for (const { label, through: advertised, body } of cases) {
      const selector = body.status === "CUT_AVAILABLE" ? { request_cut: true } as const : { through: advertised };
      const input = { ...identity, ...selector };
      send.mockImplementationOnce((_url, init) => Promise.resolve(Response.json({
        read_schema_version: "0.1", fixture_mode: "REFERENCE_IN_MEMORY",
        query_digest: createHash("sha256").update(canonicalStringify({ query, input })).digest("hex"),
        accepted_through: advertised, body,
      }, { headers: echoIntegrationGateHeaders(init) })));
      const callCount = send.mock.calls.length;
      await expect(adapter.readResale({ query, input }), label).rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(send.mock.calls).toHaveLength(callCount + 1);
    }
    expect(await journey.run("market-accept")).toBeUndefined();
    expect(journey.state()).toEqual(frozen);
    const writes = send.mock.calls.filter(([url]) => String(url).endsWith("/local-call"));
    expect(writes.map(([, init]) => JSON.parse(String(init?.body)).action)).toEqual(orderedActions);
  });

  it.each([
    { query: "get_right", input: { actor: "buyer-2", right_id: "issue-1" } },
    { query: "get_presentation", input: { actor: "buyer-2", holder_role: "buyer-2", right_id: "issue-1", version: 2 } },
    list,
    { query: "get_listing", input: { actor: "buyer-2", listing_id: "list-1" } },
  ] as const)("recovers a transfer through a covering $query cut", async read => {
    const base = await open();
    const adapter = new HttpProtocolAdapter(base);
    const journey = fixtureJourney(adapter);
    await through(journey, "market-pay");
    const outcome = await journey.run("market-accept");
    if (outcome?.kind !== "CONFIRMED") throw new Error("Expected a confirmed transfer");
    const coveringCut = observed(await adapter.readResale(read)).accepted_through;
    const send = vi.fn(fetch);
    const independent = new HttpProtocolAdapter(base, send);
    await expect(independent.readResale({ query: "get_operation_recovery", input: {
      actor: FIXTURE_ACTOR, subject, operation_id: outcome.operationId, through: coveringCut,
    } })).resolves.toMatchObject({ kind: "FIXTURE_ONLY", observation: {
      accepted_through: coveringCut, body: { status: "ACCEPTED", retry_granted: false, receipt: { applied: "accept_resale", duplicate: false } },
    } });
    expect(send).toHaveBeenCalledExactlyOnceWith(base + RESALE_READ_PATHS.get_operation_recovery, expect.objectContaining({
      method: "POST", redirect: "manual",
    }));
    const [, init] = send.mock.calls[0];
    expect(new Headers(init?.headers).has("Idempotency-Key")).toBe(false);
  });

  it("recovers the original operation ID after a second adapter dispatches the identical clock write", async () => {
    const base = await open();
    const clock = { operationId: "shared-clock", idempotencyKey: "shared-clock-key" };
    const mint = (prefix: string) => (step: string) => step === "resale-clock"
      ? clock : { operationId: `${prefix}-${step}`, idempotencyKey: `${prefix}-key-${step}` };
    const original = new HttpProtocolAdapter(base);
    await through(new ResaleJourney(original, mint("market")), "resale-clock");

    const query = "get_operation_recovery";
    const input = { actor: FIXTURE_ACTOR, operation_id: clock.operationId,
      subject: { action: "resale_set_clock", field: "subject_id", id: "clock" } };
    const send = vi.fn<typeof fetch>(fetch);
    const second = new HttpProtocolAdapter(base, send);
    const { accepted_through: cut } = observed<typeof query>(await second.readResale({ query, input: { ...input, request_cut: true } }));
    expect(cut.journal_entries).toBe(1);
    const request = { query, input: { ...input, through: cut } } as const;
    const first = observed<typeof query>(await original.readResale(request));
    expect(first.body).toMatchObject({ status: "ACCEPTED", retry_granted: false, receipt: { applied: "set_clock", duplicate: false } });

    const journey = new CommerceJourney("resale", second, mint("booking"));
    while (journey.state().next !== "resale-clock") {
      const next = journey.state().next;
      if (!next) throw new Error("Missing qualified clock setup");
      expect(await journey.run(next), next).toMatchObject({ kind: "CONFIRMED" });
    }
    let duplicateTrace: string | null = null;
    send.mockImplementationOnce(async (url, init) => {
      const response = await fetch(url, init);
      duplicateTrace = new Headers(init?.headers).get("X-Request-Id");
      expect(await response.clone().json()).toMatchObject({ duplicate: true, applied: null });
      return response;
    });
    await expect(journey.run("resale-clock")).resolves.toMatchObject({ kind: "UNKNOWN", code: "INVALID_FSM_RECEIPT" });
    if (!duplicateTrace) throw new Error("Missing duplicate write trace");

    const callCount = send.mock.calls.length;
    expect(observed<typeof query>(await second.readResale(request))).toEqual(first);
    expect(send.mock.calls).toHaveLength(callCount + 1);
    await expect(second.readResale({
      query, input: { actor: input.actor, subject: input.subject, trace_id: duplicateTrace, through: cut },
    })).resolves.toMatchObject({ observation: unknown });
  });

  it("recovers a reused operation ID through a fresh cut after restarting the gate on the same port", async () => {
    const base = await open();
    const send = vi.fn(fetch);
    const adapter = new HttpProtocolAdapter(base, send);
    const operationId = "reused-op";
    const journey = (generation: string) => new ResaleJourney(adapter, step => ({
      operationId: step === "resale-clock" || step === "market-reserve" ? operationId : `${generation}-${step}`,
      idempotencyKey: `key-${generation}-${step}`,
    }));
    const query = "get_operation_recovery";
    const selector = {
      actor: FIXTURE_ACTOR, operation_id: operationId,
      subject: { action: "resale_set_clock", field: "subject_id", id: "clock" },
    };
    const requestCut = { query, input: { ...selector, request_cut: true } } as const;

    await through(journey("before-restart"), "resale-clock");
    const firstTrace = new Headers(send.mock.lastCall?.[1]?.headers).get("X-Request-Id");
    if (!firstTrace) throw new Error("Missing original clock write trace");
    const before = observed<typeof query>(await adapter.readResale(requestCut));
    expect(before.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
    await stopGate(child);
    expect(await open(new URL(base).port)).toBe(base);

    await expect(adapter.readResale(requestCut)).resolves.toMatchObject({ observation: unknown });
    const restartedJourney = journey("after-restart");
    await through(restartedJourney, "resale-clock");
    const after = observed<typeof query>(await adapter.readResale(requestCut));
    expect(after.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
    expect(after.accepted_through.generation).not.toBe(before.accepted_through.generation);

    await expect(adapter.readResale({ query, input: { ...selector, through: before.accepted_through } }))
      .resolves.toMatchObject({ observation: unknown });
    await expect(adapter.readResale({
      query, input: { actor: selector.actor, subject: selector.subject, trace_id: firstTrace, through: after.accepted_through },
    })).resolves.toMatchObject({ observation: unknown });
    const throughNewCut = { query, input: { ...selector, through: after.accepted_through } } as const;
    await expect(adapter.readResale(throughNewCut)).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false, receipt: { duplicate: false, applied: "set_clock" } } },
    });

    expect(await restartedJourney.run("market-reserve")).toMatchObject({ kind: "CONFIRMED" });
    await expect(adapter.readResale(throughNewCut)).resolves.toMatchObject({ observation: unknown });
    const writes = send.mock.calls.filter(([url]) => String(url).endsWith("/local-call"));
    expect(writes.map(([, init]) => JSON.parse(String(init?.body)).action))
      .toEqual([...orderedActions.slice(0, 3), ...orderedActions.slice(0, 4)]);
  });

  it("reports a busy worker as CORE_BUSY with one attempt and zero retry authority", async () => {
    // Use the producer's worker-blocking pattern on its real HTTP server.
    // The event is released by a cutoff timer and the producer checkout is read-only.
    const entry = ["-c", `
from threading import Event, Timer
from integration_gate.server import build_server
server = build_server("127.0.0.1", 0, 0.25, 65536)
perform_read = server.perform_read
def delayed(query, request):
    if request["actor"] == "occupy-worker":
        finish = Event()
        Timer(1.25, finish.set).start()
        print("fixture-worker-blocked", flush=True)
        finish.wait(2)
    return perform_read(query, request)
server.perform_read = delayed
print("integration-gate listening 127.0.0.1", server.server_address[1], flush=True)
server.serve_forever()
`];
    const { baseUrl, child: busyGate } = await startGate(root, [], entry);
    child = busyGate;
    let blocked = false;
    busyGate.stdout?.on("data", chunk => { if (String(chunk).includes("fixture-worker-blocked")) blocked = true; });
    const send = vi.fn(fetch);
    const adapter = new HttpProtocolAdapter(baseUrl, send);
    const occupying = adapter.readResale({ ...list, input: { actor: "occupy-worker" } });
    for (let wait = 0; wait < 100 && !blocked; wait++) await delay(5);
    expect(blocked).toBe(true);
    const query = "get_operation_recovery";
    const input = { actor: FIXTURE_ACTOR, subject, operation_id: "no-evidence", request_cut: true } as const;
    await expect(adapter.readResale({ query, input })).resolves.toMatchObject({
      kind: "REFUSED", status: 503, error: "CORE_BUSY", retry_granted: false,
    });
    await expect(occupying).resolves.toMatchObject({ kind: "REFUSED", status: 503, error: "CORE_BUSY" });
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      baseUrl + RESALE_READ_PATHS.list_open_listings, baseUrl + RESALE_READ_PATHS.get_operation_recovery,
    ]);
  });
});
