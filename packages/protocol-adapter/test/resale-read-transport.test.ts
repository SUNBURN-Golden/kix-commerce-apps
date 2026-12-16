import { createHash } from "node:crypto";
import http, { createServer, type Server } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { commandFor, FIXTURE_ACTOR } from "../src/commerce-journey-command.js";
import { FSM_BASE_KEYS } from "../src/commerce-journey-fixture.js";
import { HttpProtocolAdapter, echoIntegrationGateHeaders } from "../src/http-adapter.js";
import { StubProtocolAdapter } from "../src/stub-adapter.js";
import { dispatchResaleRead as browserRead } from "../src/adapter-transport.browser.js";
import { PRODUCT_RESALE_READS, type ResaleReadRequest, type ResaleReadWatermark } from "../src/resale-market-reads.js";
import { RESALE_READ_PATHS } from "../src/resale-read-paths.js";
import { STUB_RESALE_REQUEST_SCHEMAS } from "../src/resale-read-stub.js";
import { dispatchResaleRead, ResaleRecoveryAttempts, verifyResaleReadGrant } from "../src/resale-read-transport.node.js";
import { marketPreview } from "../src/resale-journey-fixture.js";
import { journeyFor } from "./support/commerce-journey.js";
import { fixtureJourney, through } from "./support/resale-journey.js";

const base = "http://127.0.0.1:8765";
const list = { query: "list_open_listings", input: { actor: "viewer" } } as const;
const recovery = { actor: "actor", operation_id: "op", subject: { action: "resale_accept_resale", field: "transfer_id", id: "transfer-1" } };
const watermark = { source: "resale", generation: "a".repeat(32), logical_time_ms: 1000000, journal_entries: 1, token: "1".repeat(64) };
const observation = {
  read_schema_version: "0.1", fixture_mode: "REFERENCE_IN_MEMORY",
  query_digest: createHash("sha256").update('{"input":{"actor":"viewer"},"query":"list_open_listings"}').digest("hex"),
  accepted_through: watermark, body: { entries: [], next_cursor: null, truncated: false },
};

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback port");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

describe.each([
  { query: "get_listing", source: "resale" },
  { query: "get_settlement", source: "settlement" },
] as const)("$query source watermark", ({ query, source }) => {
  const path = new URL(`../vendor/commerce-journey/reference/read_model/vectors/${source}.json`, import.meta.url);
  const { body, accepted_through } = JSON.parse(readFileSync(path, "utf8")).queries[query].vectors[0].expected.ok;
  const input = query === "get_listing"
    ? { actor: body.seller_role, listing_id: body.listing_id }
    : { actor: "organizer-1", listing_id: body.trade_id };
  const request = { query, input };
  const cut = { source, generation: watermark.generation, token: watermark.token, ...accepted_through };
  const query_digest = createHash("sha256").update(JSON.stringify({ input, query })).digest("hex");

  function reply(count: number, journal = cut.journal_entries) {
    return {
      ...observation, query_digest, accepted_through: { ...cut, journal_entries: journal },
      body: { ...body, accepted_entries: count },
    };
  }

  it.each([
    ["lower", body.accepted_entries, cut.journal_entries, true],
    ["equal", body.accepted_entries, body.accepted_entries, true],
    ["zero", 0, cut.journal_entries, false],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1, cut.journal_entries, false],
    ["above watermark", cut.journal_entries + 1, cut.journal_entries, false],
  ] as const)("checks subject count (%s) in one POST", async (_, count, journal, valid) => {
    const evidence = reply(count, journal);
    const send = vi.fn<typeof fetch>((_url, init) => Promise.resolve(Response.json(evidence, { headers: echoIntegrationGateHeaders(init) })));
    const result = new HttpProtocolAdapter(base, send).readResale(request);
    if (valid) {
      await expect(result).resolves.toMatchObject({ kind: "FIXTURE_ONLY", source: "integration-gate", observation: evidence });
    } else {
      await expect(result).rejects.toMatchObject({ code: "GATE_STATUS" });
    }
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe(`${base}${RESALE_READ_PATHS[query]}`);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", body: JSON.stringify(input) });
    expect(new Headers(init?.headers).has("Idempotency-Key")).toBe(false);
  });

  it("observes only valid cuts for recovery", async () => {
    const attempts = new ResaleRecoveryAttempts();
    attempts.observePosition({ ...cut, journal_entries: 1 });
    const observe = vi.spyOn(attempts, "observePosition");
    const trace = { requestId: "request", correlationId: "correlation" };
    for (const count of [0, Number.MAX_SAFE_INTEGER + 1, cut.journal_entries + 1]) {
      const exchange = vi.fn(async () => ({ status: 200, body: reply(count), trace }));
      await expect(dispatchResaleRead(request, exchange, attempts)).rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(exchange).toHaveBeenCalledOnce();
      expect(observe).not.toHaveBeenCalled();
    }
    const exchange = vi.fn(async () => ({ status: 200, body: reply(body.accepted_entries), trace }));
    await expect(dispatchResaleRead(request, exchange, attempts)).resolves.toMatchObject({ kind: "FIXTURE_ONLY" });
    expect(exchange).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledExactlyOnceWith(cut);
  });

  it("refuses browser HTTP before exchange", async () => {
    const send = vi.fn();
    await expect(browserRead(request, send)).resolves.toMatchObject({
      kind: "NOT_BOUND", reason: "Fixture HTTP reads require Node loopback.",
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("resale read qualification and exchange", () => {
  it("admits exactly six fixture POST routes and refuses each product read in both adapters", async () => {
    expect(Object.values(RESALE_READ_PATHS).sort()).toEqual([
      "/x-kix-contract-only/read/list_open_listings", "/x-kix-contract-only/read/get_listing",
      "/x-kix-contract-only/read/get_right", "/x-kix-contract-only/read/get_presentation",
      "/x-kix-contract-only/read/get_settlement", "/x-kix-contract-only/read/get_operation_recovery",
    ].sort());
    const send = vi.fn<typeof fetch>();
    for (const adapter of [new HttpProtocolAdapter(base, send), new StubProtocolAdapter()]) {
      for (const query of PRODUCT_RESALE_READS) {
        await expect(adapter.readResale({ query })).resolves.toEqual({
          kind: "NOT_BOUND", query, reason: "Product and Protocol decisions are pending.",
        });
      }
    }
    expect(PRODUCT_RESALE_READS).toHaveLength(7);
    expect(send).not.toHaveBeenCalled();
  });

  it("uses the exact pinned request schemas in the stub", () => {
    const pin = JSON.parse(readFileSync(new URL("../vendor/kix-protocol.integration-gate.openapi.json", import.meta.url), "utf8"));
    const schemas = Object.fromEntries(Object.entries(RESALE_READ_PATHS).map(([query, path]) => [
      query, pin.paths[path].post.requestBody.content["application/json"].schema,
    ]));
    expect(STUB_RESALE_REQUEST_SCHEMAS).toEqual(schemas);
  });

  it("refuses unpaired Unicode surrogates before sending the read", async () => {
    const send = vi.fn<typeof fetch>();
    const adapter = new HttpProtocolAdapter(base, send);
    for (const request of [
      { ...list, input: { actor: "\uD800" } },
      { ...list, input: { actor: "viewer", cursor: "x".repeat(53) + "\uDFFF" } },
      { query: "get_operation_recovery", input: { ...recovery, request_cut: true, subject: { ...recovery.subject, id: "\uD800" } } },
    ] as const) {
      await expect(adapter.readResale(request)).rejects.toMatchObject({ code: "READ_REQUEST_INVALID", requestId: undefined });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("checks the receipt for the exact write trace even when another write reuses its operation ID", () => {
    const step = "resale-clock";
    const command = commandFor({ step, operationId: "op-clock", idempotencyKey: "key-clock", links: {} });
    const subject = {
      actor: command.actor,
      subject: { action: command.action, field: "subject_id", id: "clock" },
    };
    const coveringCut = { ...watermark, journal_entries: 2 };
    const input = { ...subject, trace_id: "first-trace", through: coveringCut };
    const byOperation = { ...subject, operation_id: command.operationId, through: coveringCut };
    const receipt = {
      ...Object.fromEntries(FSM_BASE_KEYS.resale.map(key => [key, false])),
      applied: "set_clock", external_marketplace: "UNSUPPORTED", external_payment: "UNSUPPORTED",
      lifecycle_authority: "IN_MEMORY_FSM", logical_time_ms: 1_000_000, provenance: "MOCK_GATE_ONLY",
    };
    const attempts = new ResaleRecoveryAttempts();
    attempts.observePosition(watermark);
    const first = attempts.begin(step, command);
    first.dispatch("first-trace");
    expect(attempts.matches({ ...input, through: watermark }, watermark, receipt)).toBe(false);
    expect(attempts.matches({ ...byOperation, through: watermark }, watermark, receipt)).toBe(true);
    expect(attempts.matches(input, coveringCut, receipt)).toBe(true);
    first.confirmed(receipt);
    expect(attempts.matches({ ...byOperation, through: watermark }, watermark, receipt)).toBe(false);
    expect(attempts.matches(input, coveringCut, receipt)).toBe(true);
    expect(attempts.matches(input, coveringCut, { ...receipt, duplicate: true })).toBe(false);
    expect(attempts.matches(input, coveringCut, { ...receipt, role_authenticated: true })).toBe(false);

    const conflict = commandFor({ step, operationId: "op-clock", idempotencyKey: "key-changed", links: {} });
    attempts.observePosition(coveringCut);
    attempts.begin(step, conflict).dispatch("conflict-trace");
    expect(attempts.matches(input, coveringCut, receipt)).toBe(true);
    const freshGeneration = { ...watermark, generation: "b".repeat(32) };
    expect(attempts.matches({ ...byOperation, through: freshGeneration }, freshGeneration, receipt)).toBe(true);
  });

  it("rejects unlisted routes, malformed selectors and a non-loopback origin before sending", async () => {
    const send = vi.fn<typeof fetch>();
    const adapter = new HttpProtocolAdapter(base, send);
    for (const request of [
      { query: "/x-kix-contract-only/local-call", input: { actor: "viewer" } },
      { query: "get_show", input: { actor: "viewer" } }, { query: "__proto__", input: { actor: "viewer" } },
      { ...list, input: { actor: "viewer", limit: 101 } }, { ...list, input: { actor: " viewer" } },
      { ...list, input: { actor: "\u0085viewer" } }, { ...list, input: { actor: "viewer\u001c" } },
      { ...list, input: { actor: "viewer", productId: "demo-001" } }, { query: "get_listing", input: { actor: "viewer" } },
      ...[-1, 1.25, Infinity].map(version => ({
        query: "get_presentation", input: { ...list.input, right_id: "right", holder_role: "viewer", version },
      })),
      ...[
        recovery, { ...recovery, request_cut: false }, { ...recovery, request_cut: true, through: watermark },
        { ...recovery, trace_id: "trace", request_cut: true }, { ...recovery, request_cut: true, subject: { ...recovery.subject, other: 1 } },
      ].map(input => ({ query: "get_operation_recovery", input })),
    ]) {
      await expect(adapter.readResale(request as ResaleReadRequest)).rejects.toMatchObject({
        code: /^(NOT_BOUND|READ_REQUEST_INVALID)$/, requestId: undefined,
      });
    }
    for (const host of ["localhost", "127.0.0.2", "example.org", "[::1]"]) {
      expect(() => new HttpProtocolAdapter(`http://${host}:8765`, send)).toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("selects the exact grant and rejects wrong kind, revision, digest, and mixed manifest inputs", () => {
    const read = (file: string) => readFileSync(new URL(`../vendor/kix-sdk-0/compat/${file}`, import.meta.url), "utf8");
    const manifest = read("manifests/manifest.commerce-resale-read-transport-1.json");
    const profile = read("profiles/commerce-resale-read-transport-1.profile.json");
    expect(() => verifyResaleReadGrant()).not.toThrow();
    for (const value of [
      manifest.replace("SEMANTIC_CONFORMANCE", "BOOTSTRAP"),
      manifest.replace("commerce-resale-read-transport-1", "other-revision"),
      read("manifests/manifest.read-model-reference-1.json"),
    ]) expect(() => verifyResaleReadGrant(value)).toThrow(/qualification/);
    expect(() => verifyResaleReadGrant(manifest, "0".repeat(64) + "\n")).toThrow(/qualification/);
    expect(() => verifyResaleReadGrant(manifest, undefined, profile.replace("local fixture resale reads only", "none"))).toThrow(/qualification/);
  });

  it("sends the validated request once without retry headers and rejects mismatched response shapes and digests", async () => {
    const send = vi.fn<typeof fetch>((_url, init) => Promise.resolve(Response.json(observation, { headers: echoIntegrationGateHeaders(init) })));
    const adapter = new HttpProtocolAdapter(base, send);
    await expect(adapter.readResale(list)).resolves.toMatchObject({ kind: "FIXTURE_ONLY", observation });
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe(`${base}${RESALE_READ_PATHS.list_open_listings}`);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", body: '{"actor":"viewer"}' });
    expect(new Headers(init?.headers).has("Idempotency-Key")).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    for (const body of [
      { ...observation, query_digest: "0".repeat(64) },
      { ...observation, accepted_through: { ...watermark, logical_time_ms: undefined } },
      { ...observation, body: { ...observation.body, entries: [{ listing_id: "incomplete" }] } },
      { ...observation, fixture_mode: "PRODUCTION" },
    ]) {
      send.mockClear().mockImplementationOnce((_url, init) => Promise.resolve(Response.json(body, { headers: echoIntegrationGateHeaders(init) })));
      await expect(adapter.readResale(list)).rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(send).toHaveBeenCalledOnce();
    }
    send.mockClear().mockRejectedValueOnce(new Error("transport lost"));
    await expect(adapter.readResale(list)).rejects.toMatchObject({ code: "GATE_UNAVAILABLE" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("only accepts a presentation match for the current holder and version of an active unlisted right", async () => {
    const query = "get_presentation";
    const current = { actor: "buyer-2", right_id: "issue-1", holder_role: "buyer-2", version: 2 };
    const right = {
      right_id: current.right_id, show_id: "show-1", holder_role: current.actor, state: "ACTIVE", version: 2,
      listing_id: null, admission_id: null, last_payment: null, last_payer: null, last_amount: null, generation: 1, slot: 0,
    };
    const send = vi.fn<typeof fetch>();
    const adapter = new HttpProtocolAdapter(base, send);
    const read = (input = current, currentRight: { state: string; listing_id: string | null } = right, matches = true) => {
      const query_digest = createHash("sha256").update(JSON.stringify({ input: {
        actor: input.actor, holder_role: input.holder_role, right_id: input.right_id, version: input.version,
      }, query })).digest("hex");
      send.mockClear().mockImplementationOnce((_url, init) => Promise.resolve(Response.json({
        ...observation, query_digest, body: {
          ...Object.fromEntries(FSM_BASE_KEYS.resale.map(key => [key, false])),
          applied: "view_presentation", external_marketplace: "UNSUPPORTED", external_payment: "UNSUPPORTED",
          lifecycle_authority: "IN_MEMORY_FSM", logical_time_ms: 1_000_000, provenance: "MOCK_GATE_ONLY", right: { ...right, ...currentRight },
          presentation: { right_id: input.right_id, holder_role: input.holder_role, version: input.version,
            current_holder_role: right.holder_role, current_version: right.version, matches_current_right: matches,
            venue_credential_reissued: false, admission_routing_production: false },
        },
      }, { headers: echoIntegrationGateHeaders(init) })));
      return adapter.readResale({ query, input });
    };

    await expect(read()).resolves.toMatchObject({ kind: "FIXTURE_ONLY" });
    await expect(read({ ...current, version: 1 }, right, false)).resolves.toMatchObject({ kind: "FIXTURE_ONLY" });
    await expect(read({ ...current, version: 2 ** 53 }, right, false)).resolves.toMatchObject({ kind: "FIXTURE_ONLY" });
    for (const reply of [
      () => read({ ...current, version: 1 }),
      () => read({ ...current, holder_role: "buyer-1" }),
      () => read(current, { ...right, state: "CONSUMED" }),
      () => read(current, { ...right, listing_id: "list-1" }),
      () => read(current, right, false),
    ]) {
      await expect(reply()).rejects.toMatchObject({ code: "GATE_STATUS" });
      expect(send).toHaveBeenCalledOnce();
    }
  });

  it("refuses one redirect response and makes zero requests to its target", async () => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      received.push(request.url ?? "");
      request.resume();
      response.writeHead(307, { location: "/redirect-target" }).end();
    });
    const origin = await listen(server);
    try {
      const adapter = new HttpProtocolAdapter(origin);
      await expect(adapter.readResale(list)).rejects.toMatchObject({ code: "GATE_TRANSPORT" });
      expect(received).toEqual([RESALE_READ_PATHS.list_open_listings]);
    } finally {
      await close(server);
    }
  });

  it("sends one direct POST and bypasses both global fetch and Node's environment proxy", async () => {
    const hits = vi.fn();
    const proxy = createServer((_request, response) => { hits(); response.writeHead(502).end(); });
    proxy.on("connect", (_request, socket) => {
      hits();
      socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    });
    const received = vi.fn();
    const gate = createServer((request, response) => {
      received(request.method, request.url, request.headers["idempotency-key"]);
      request.resume();
      const headers = new Headers();
      for (const key of ["x-request-id", "x-correlation-id"]) headers.set(key, String(request.headers[key]));
      response.writeHead(200, echoIntegrationGateHeaders({ headers })).end(JSON.stringify(observation));
    });
    const proxyOrigin = await listen(proxy);
    const gateOrigin = await listen(gate);
    // Node 24 can install the actual environment proxy without restarting the process.
    const enableProxy = Reflect.get(http, "setGlobalProxyFromEnv") as
      ((env: { HTTP_PROXY: string; NO_PROXY: string }) => () => void) | undefined;
    const restoreProxy = enableProxy?.({ HTTP_PROXY: proxyOrigin, NO_PROXY: "localhost" });
    const globalSend = vi.spyOn(globalThis, "fetch");
    try {
      await expect(new HttpProtocolAdapter(gateOrigin).readResale(list)).resolves.toMatchObject({ kind: "FIXTURE_ONLY" });
      expect(received.mock.calls).toEqual([["POST", RESALE_READ_PATHS.list_open_listings, undefined]]);
      expect(globalSend).not.toHaveBeenCalled();
      expect(hits).not.toHaveBeenCalled();
    } finally {
      globalSend.mockRestore();
      restoreProxy?.();
      await Promise.all([close(gate), close(proxy)]);
    }
  });

  it("returns browser unavailability before attempting an exchange", async () => {
    const send = vi.fn();
    await expect(browserRead(list, send)).resolves.toMatchObject({ kind: "NOT_BOUND", reason: "Fixture HTTP reads require Node loopback." });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses malformed stub requests before issuing a read or using recovery evidence", async () => {
    const adapter = new StubProtocolAdapter();
    await adapter.advanceCommerceJourney({ step: "resale-clock", operationId: "clock", idempotencyKey: "key-clock", links: {} });
    const query = "get_operation_recovery";
    const selector = { actor: FIXTURE_ACTOR, operation_id: "clock", subject: { action: "resale_set_clock", field: "subject_id", id: "clock" } };
    const cut = await adapter.readResale({ query, input: { ...selector, request_cut: true } });
    if (cut.kind !== "FIXTURE_ONLY" || !("body" in cut.observation)) throw new Error("Expected a stub recovery cut");
    const through = cut.observation.accepted_through;
    await expect(adapter.readResale({ query, input: { ...selector, through } })).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false } },
    });
    await expect(adapter.readResale({ ...list, input: { actor: "🎫".repeat(100) } })).resolves.toMatchObject({ kind: "FIXTURE_ONLY" });

    for (const request of [
      { ...list, input: { actor: "🎫".repeat(101) } },
      { ...list, input: { actor: "\u001cviewer" } },
      { ...list, input: { actor: "\ud800" } },
      { ...list, input: { ...list.input, cursor: "short" } },
      { ...list, input: { ...list.input, limit: null } },
      { ...list, input: { ...list.input, minimum_watermark: { ...through, extra: true } } },
      { query: "get_listing", input: { ...list.input, listing_id: "" } },
      { query: "get_right", input: { ...list.input } },
      { query: "get_presentation", input: { ...list.input, right_id: "right", holder_role: "viewer", version: -1 } },
      { query: "get_settlement", input: { ...list.input, listing_id: "listing", settlement_id: "unlisted" } },
      { query, input: { ...selector, through, subject: { ...selector.subject, extra: true } } },
      { query, input: { ...selector, through, subject: null } },
      { query, input: { ...selector, through, trace_id: "trace" } },
      { query, input: { ...selector, through, request_cut: true } },
      { query, input: { actor: selector.actor, subject: selector.subject, trace_id: "x".repeat(65), request_cut: true } },
    ]) {
      await expect(adapter.readResale(request as ResaleReadRequest)).resolves.toEqual({
        kind: "REFUSED", query: request.query, status: 400, error: "READ_REQUEST_INVALID", retry_granted: false,
      });
    }
  });

  it.each([true, false])("fences stub recovery after a conflicting reservation attempt (show registered: %s)", async registered => {
    const adapter = new StubProtocolAdapter();
    if (registered) await through(fixtureJourney(adapter), "market-show");
    const clock = { step: "resale-clock", operationId: "shared-op", idempotencyKey: "clock-key", links: {} } as const;
    await adapter.advanceCommerceJourney(clock);
    const query = "get_operation_recovery";
    const selector = {
      actor: FIXTURE_ACTOR, operation_id: clock.operationId, subject: { action: "resale_set_clock", field: "subject_id", id: "clock" },
    };
    const cutRequest = { query, input: { ...selector, request_cut: true } } as const;
    const cut = await adapter.readResale(cutRequest);
    if (cut.kind !== "FIXTURE_ONLY" || !("body" in cut.observation)) throw new Error("Expected a stub recovery cut");
    expect(cut.observation.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
    const cutRead = { query, input: { ...selector, through: cut.observation.accepted_through } } as const;
    await expect(adapter.advanceCommerceJourney(clock)).rejects.toThrow(/duplicate attempt/);
    await expect(adapter.readResale(cutRead)).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false } },
    });
    const reserve = adapter.advanceCommerceJourney({
      step: "market-reserve", operationId: clock.operationId, idempotencyKey: "reserve-key", links: { show_id: "show-1" },
    });
    if (registered) await expect(reserve).resolves.toMatchObject({ "reservation.phase": "HELD" });
    else await expect(reserve).rejects.toMatchObject({ code: "UNKNOWN_SHOW" });
    for (const request of [cutRequest, cutRead]) {
      await expect(adapter.readResale(request)).resolves.toMatchObject({
        kind: "FIXTURE_ONLY", observation: { status: "UNKNOWN", retry_granted: false },
      });
    }
  });

  it("refuses the oldest cursor after 129 distinct viewers without changing the listing cut", async () => {
    const adapter = new StubProtocolAdapter();
    await through(fixtureJourney(adapter), "market-list");
    const booking = journeyFor("resale", adapter);
    while (booking.state().confirmed !== "list-A") {
      const next = booking.state().next;
      if (!next) throw new Error("Missing listing step");
      expect(await booking.run(next)).toMatchObject({ kind: "CONFIRMED" });
    }
    const page = (actor: string, cursor?: string) => adapter.readResale({
      query: "list_open_listings", input: { actor, limit: 1, ...(cursor ? { cursor } : {}) },
    });
    const first = await page("viewer");
    if (first.kind !== "FIXTURE_ONLY" || !first.observation.body.next_cursor) throw new Error("Expected two listings");
    const preview = marketPreview("market-list");
    expect(preview.action).toBe("resale_list_resale");
    expect(preview.fields).toContainEqual(["listing_id", first.observation.body.entries[0].listing_id]);
    const cursor = first.observation.body.next_cursor;
    await expect(page("viewer", cursor)).resolves.toMatchObject({ observation: { body: { truncated: false } } });
    // main (#152) retains 128 stub cursors; the oldest is evicted by the 129th distinct viewer.
    for (let i = 0; i < 128; i++) await page(`other-${i}`);
    await expect(page("viewer", cursor)).resolves.toMatchObject({ kind: "REFUSED", error: "READ_CURSOR_REFUSED" });
  });

  it("returns UNKNOWN for an evicted cut even while the receipt remains available", async () => {
    const adapter = new StubProtocolAdapter();
    const query = "get_operation_recovery";
    const selector = { actor: FIXTURE_ACTOR, operation_id: "tick-0",
      subject: { action: "resale_set_clock", field: "subject_id", id: "clock" } };
    const tick = async (index: number) => {
      await adapter.advanceCommerceJourney({ step: "resale-clock", operationId: `tick-${index}`, idempotencyKey: `key-${index}`, links: {} });
      const cut = await adapter.readResale({ query, input: { ...selector, request_cut: true } });
      if (cut.kind !== "FIXTURE_ONLY" || !("body" in cut.observation)) throw new Error("Missing cut");
      return cut.observation.accepted_through;
    };
    const through = await tick(0);
    for (let i = 1; i <= 64; i++) await tick(i);
    await expect(adapter.readResale({ query, input: { ...selector, through } })).resolves.toMatchObject({
      observation: { status: "UNKNOWN", retry_granted: false },
    });
  });

  it("evicts the oldest stub recovery receipt after 129 accepted writes", async () => {
    const adapter = new StubProtocolAdapter();
    const query = "get_operation_recovery";
    const selector = (index: number) => ({
      actor: FIXTURE_ACTOR, operation_id: `clock-${index}`,
      subject: { action: "resale_set_clock", field: "subject_id", id: "clock" },
    });
    const requestCut = (index: number) => adapter.readResale({ query, input: { ...selector(index), request_cut: true } });
    const write = (index: number) => adapter.advanceCommerceJourney({
      step: "resale-clock", operationId: selector(index).operation_id, idempotencyKey: `key-${index}`, links: {},
    });

    for (let index = 0; index < 128; index++) await write(index);
    const cut = await requestCut(0);
    if (cut.kind !== "FIXTURE_ONLY" || !("body" in cut.observation)) throw new Error("Expected a stub recovery cut");
    expect(cut.observation.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
    const through = cut.observation.accepted_through;
    await expect(adapter.readResale({ query, input: { ...selector(0), through } })).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false } },
    });

    await write(128);
    const unknown = { kind: "FIXTURE_ONLY", observation: { status: "UNKNOWN", retry_granted: false } };
    await expect(requestCut(0)).resolves.toMatchObject(unknown);
    await expect(adapter.readResale({ query, input: { ...selector(0), through } })).resolves.toMatchObject(unknown);
    await expect(adapter.readResale({ query, input: { ...selector(1), through } })).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false } },
    });
  });

  it("keeps recovery UNKNOWN for a fresh write after the shared 2,048 identity slots fill", async () => {
    const adapter = new StubProtocolAdapter();
    const query = "get_operation_recovery";
    const selector = (index: number) => ({
      actor: FIXTURE_ACTOR, operation_id: `clock-${index}`,
      subject: { action: "resale_set_clock", field: "subject_id", id: "clock" },
    });
    const write = (index: number) => adapter.advanceCommerceJourney({
      step: "resale-clock", operationId: selector(index).operation_id, idempotencyKey: `key-${index}`, links: {},
    });
    const requestCut = (index: number) => adapter.readResale({ query, input: { ...selector(index), request_cut: true } });

    for (let index = 0; index < 1023; index++) await write(index);
    // An identical refused attempt uses a trace slot and preserves the operation ID's first receipt.
    await expect(write(1022)).rejects.toThrow("duplicate attempt");
    await write(1023); // The operation ID takes the final slot before the trace.
    await expect(write(1024)).resolves.toMatchObject({ logical_time_ms: 1_000_000 });
    const cut = await requestCut(1023);
    if (cut.kind !== "FIXTURE_ONLY" || !("body" in cut.observation)) throw new Error("Expected a stub recovery cut");
    expect(cut.observation.body).toEqual({ status: "CUT_AVAILABLE", retry_granted: false });
    const through = cut.observation.accepted_through;
    const unknown = { kind: "FIXTURE_ONLY", observation: { status: "UNKNOWN", retry_granted: false } };
    await expect(requestCut(1024)).resolves.toMatchObject(unknown);
    await expect(adapter.readResale({ query, input: { ...selector(1024), through } })).resolves.toMatchObject(unknown);
    for (const index of [896, 1022, 1023]) {
      await expect(adapter.readResale({ query, input: { ...selector(index), through } })).resolves.toMatchObject({
        observation: { body: { status: "ACCEPTED", retry_granted: false } },
      });
    }
  });

  it("observes the stub sale through independent listed, paid, transfer, and unbound settlement facts", async () => {
    const adapter = new StubProtocolAdapter();
    const journey = fixtureJourney(adapter);
    await through(journey, "market-list");
    await expect(adapter.readResale(list)).resolves.toMatchObject({
      source: "stub", observation: { body: { entries: [{ listing_id: "list-1", phase: "LISTED" }] } },
    });
    const listing = { query: "get_listing", input: { actor: "buyer-1", listing_id: "list-1" } } as const;
    await expect(adapter.readResale(listing)).resolves.toMatchObject({ observation: { body: { payment_ref: null, ownership_transferred: false } } });
    await journey.run("market-hold");
    await journey.run("market-pay");
    await expect(adapter.readResale(listing)).resolves.toMatchObject({
      observation: { body: { phase: "PAYMENT_NOTED", payment_ref: "cd".repeat(32), ownership_transferred: false } },
    });
    await journey.run("market-accept");
    await expect(adapter.readResale(listing)).resolves.toMatchObject({
      observation: { body: { phase: "TRANSFERRED", settlement_id: null, settlement_gate: "UNBOUND" } },
    });
    await expect(adapter.readResale({ query: "get_settlement", input: listing.input })).resolves.toMatchObject({
      kind: "REFUSED", status: 404, error: "NOT_FOUND",
    });
    for (const [version, matches] of [[0, false], [101, false], [2, true], [2 ** 53, false], [2 ** 80, false], [Number.MAX_VALUE, false]] as const) {
      await expect(adapter.readResale({
        query: "get_presentation", input: { actor: "buyer-2", right_id: "issue-1", holder_role: "buyer-2", version },
      })).resolves.toMatchObject({
        observation: { body: { presentation: { version, current_version: 2, matches_current_right: matches } } },
      });
    }
  });
});

describe("stub read retention", () => {
  const query = "get_operation_recovery";
  const unknown = { kind: "FIXTURE_ONLY", query, source: "stub", observation: { status: "UNKNOWN", retry_granted: false } };
  const clock = (index: number) => ({
    actor: FIXTURE_ACTOR, operation_id: `clock-${index}`,
    subject: { action: "resale_set_clock", field: "subject_id", id: "clock" },
  });
  function writeClock(adapter: StubProtocolAdapter, index: number) {
    return adapter.advanceCommerceJourney({
      step: "resale-clock", operationId: clock(index).operation_id, idempotencyKey: `clock-key-${index}`, links: {},
    });
  }
  async function page(adapter: StubProtocolAdapter, actor = "viewer") {
    const result = await adapter.readResale({ query: list.query, input: { actor, limit: 1 } });
    if (result.kind !== "FIXTURE_ONLY" || result.source !== "stub") throw new Error("Expected a stub page");
    return result.observation;
  }
  const unmet = { kind: "REFUSED", status: 422, error: "READ_WATERMARK_UNMET", retry_granted: false };

  it("retains the last 64 distinct cuts and requires covering evidence even for retained receipts", async () => {
    const adapter = new StubProtocolAdapter();
    const cuts: ResaleReadWatermark[] = [];
    for (let index = 0; index < 96; index++) {
      await writeClock(adapter, index);
      cuts.push((await page(adapter)).accepted_through);
      if ([63, 64, 65, 96].includes(cuts.length)) {
        const reads = await adapter["resaleReads"];
        expect(reads!["cuts"].size).toBe(Math.min(64, cuts.length));
        expect([...reads!["cuts"].values()]).toEqual(cuts.slice(-64));
      }
    }
    expect(new Set(cuts.map(cut => cut.token)).size).toBe(96);
    const oldest = cuts[32]!;
    const newest = cuts[95]!;
    for (const minimum_watermark of [oldest, newest]) {
      await expect(adapter.readResale({ ...list, input: { ...list.input, minimum_watermark } })).resolves.toMatchObject({
        kind: "FIXTURE_ONLY", observation: { accepted_through: newest },
      });
    }
    for (const minimum_watermark of [
      cuts[0]!, cuts[31]!, { ...oldest, generation: "x".repeat(32) }, { ...oldest, source: "settlement" },
    ]) {
      await expect(adapter.readResale({ ...list, input: { ...list.input, minimum_watermark } })).resolves.toEqual({
        ...unmet, query: list.query,
      });
    }
    const input = { ...list.input, minimum_watermark: cuts[0]! };
    for (const request of [
      { ...list, input: { ...input, cursor: "x".repeat(54) } },
      { query: "get_listing", input: { ...input, listing_id: "listing" } },
      { query: "get_right", input: { ...input, right_id: "right" } },
      { query: "get_presentation", input: { ...input, right_id: "right", version: 1, holder_role: "viewer" } },
    ] as const) {
      await expect(adapter.readResale(request)).resolves.toEqual({ ...unmet, query: request.query });
    }
    await expect(adapter.readResale({ query, input: { ...clock(0), through: cuts[0]! } })).resolves.toEqual(unknown);
    await expect(adapter.readResale({ query, input: { ...clock(95), through: oldest } })).resolves.toEqual(unknown);
    await expect(adapter.readResale({ query, input: { ...clock(0), through: oldest } })).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false }, accepted_through: oldest },
    });
    await expect(adapter.readResale({ query, input: { ...clock(0), request_cut: true } })).resolves.toMatchObject({
      observation: { body: { status: "CUT_AVAILABLE", retry_granted: false }, accepted_through: newest },
    });
  });

  it("shares the FIFO across sources without promoting a reissued settlement cut", async () => {
    const adapter = new StubProtocolAdapter();
    await adapter.advanceCommerceJourney({
      step: "settle-resale-initiate", operationId: "init", idempotencyKey: "key-init", links: {},
    });
    const selector = {
      actor: FIXTURE_ACTOR, operation_id: "init",
      subject: { action: "settlement_initiate", field: "settlement_id", id: "settle-resale" },
    };
    const request = { query, input: { ...selector, request_cut: true } } as const;
    const result = await adapter.readResale(request);
    if (result.kind !== "FIXTURE_ONLY" || !("body" in result.observation)) throw new Error("Expected settlement cut");
    const cut = result.observation.accepted_through;
    expect(cut.source).toBe("settlement");
    await expect(adapter.readResale({ ...list, input: { ...list.input, minimum_watermark: cut } })).resolves.toEqual({
      ...unmet, query: list.query,
    });
    for (let index = 0; index < 63; index++) {
      await writeClock(adapter, index);
      await page(adapter);
    }
    await expect(adapter.readResale(request)).resolves.toEqual(result);
    await writeClock(adapter, 63);
    await page(adapter);
    await expect(adapter.readResale({
      query: "get_settlement", input: { actor: FIXTURE_ACTOR, listing_id: "listing-A", minimum_watermark: cut },
    })).resolves.toEqual({ ...unmet, query: "get_settlement" });
    await expect(adapter.readResale({ query, input: { ...selector, through: cut } })).resolves.toEqual(unknown);
    await expect(adapter.readResale(request)).resolves.toEqual(result);
  });

  it("retains 128 cursors in issue order until the next accepted resale write", async () => {
    const adapter = new StubProtocolAdapter();
    await writeClock(adapter, 0);
    await through(fixtureJourney(adapter), "market-list");
    const booking = journeyFor("resale", adapter);
    while (booking.state().confirmed !== "list-A") {
      const next = booking.state().next;
      if (!next) throw new Error("Missing listing setup");
      expect(await booking.run(next), next).toMatchObject({ kind: "CONFIRMED" });
    }
    const reads = await adapter["resaleReads"];
    const cursors: string[] = [];
    const actor = (index: number) => `viewer-${index}`;
    const first = await page(adapter, actor(0));
    expect(first.body).toMatchObject({ entries: [{ listing_id: "list-1" }], truncated: true });
    for (let index = 0; index < 192; index++) {
      const current = index === 0 ? first : await page(adapter, actor(index));
      expect(current.accepted_through).toEqual(first.accepted_through);
      if (!current.body.next_cursor) throw new Error("Expected cursor");
      cursors.push(current.body.next_cursor);
      if (cursors.length === 128) expect(await page(adapter, actor(0))).toEqual(first);
      if ([127, 128, 129, 192].includes(cursors.length)) {
        expect(reads!["cursors"].size).toBe(Math.min(128, cursors.length));
        expect([...reads!["cursors"].keys()]).toEqual(cursors.slice(-128));
      }
    }
    expect(new Set(cursors).size).toBe(192);
    const resume = (index: number, viewer = actor(index), limit = 1) =>
      adapter.readResale({ query: list.query, input: { actor: viewer, limit, cursor: cursors[index]! } });
    const refused = { kind: "REFUSED", query: list.query, status: 422, error: "READ_CURSOR_REFUSED", retry_granted: false };
    await expect(resume(0)).resolves.toEqual(refused);
    await expect(resume(63)).resolves.toEqual(refused);
    await expect(resume(64, actor(65))).resolves.toEqual(refused);
    await expect(resume(64, actor(64), 2)).resolves.toEqual(refused);
    for (const index of [64, 191]) {
      await expect(resume(index)).resolves.toMatchObject({
        observation: { body: { entries: [{ listing_id: "listing-A" }], next_cursor: null, truncated: false } },
      });
    }
    await expect(adapter.readResale({ query, input: { ...clock(0), through: first.accepted_through } })).resolves.toMatchObject({
      observation: { body: { status: "ACCEPTED", retry_granted: false } },
    });
    await writeClock(adapter, 1);
    expect(reads!["cursors"].size).toBe(0);
    await expect(resume(191)).resolves.toEqual(refused);
  });
});
