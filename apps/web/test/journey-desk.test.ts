import { pinDigest } from "../src/booking-journey-intent";
import { memoryStore, installAttemptStorage } from "./support/session-store";
import { createOrganizerDesk } from "../src/organizer-desk";
import { writeDeskAttempt } from "../src/desk-attempts";
import { pageSessionStore } from "../src/session-store";
import { describe, expect, it, vi } from "vitest";
import {
  GateRejectedError,
  ProtocolError,
  createStubJourneyInvoker,
  integrationHttpObservation,
  localStubObservation,
  type LocalCallInput,
  type SessionStorePort,
  type TransportObservation,
} from "@kix/protocol-adapter";
import {
  SYNTHETIC_SHOW_POLICY,
  createJourneyDesk,
  journeyPathStatus,
  type JourneyDesk,
} from "../src/journey-desk";
import { EXPECTED_STEP_REPORT, SHOW_POLICY } from "../../../packages/protocol-adapter/test/support/journey-fixture";

installAttemptStorage();

describe("journey desk", () => {
  it("keeps the synthetic policy equal to the merged fixture and does not treat it as a displayed price", () => {
    expect(SYNTHETIC_SHOW_POLICY).toEqual(SHOW_POLICY);
  });

  it("confirms create_event, prepare_trade, and accept_trade on the stub-shape invoker", async () => {
    const eventId = "evt_lanterns_journey";
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.probe();
    await desk.send(eventId, "create_event");
    await desk.send(eventId, "prepare_trade");
    await desk.send(eventId, "accept_trade");

    const model = desk.view(eventId);
    expect(model.path.kind).toBe("available-stub-shape");
    expect(model.rows.map((row) => row.status)).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(model.rows.map((row) => row.receipt?.map((field) => field.key))).toEqual(
      EXPECTED_STEP_REPORT.map((row) => row.resultKeys),
    );
    expect(calls.map((call) => call.action)).toEqual(["create_event", "prepare_trade", "accept_trade"]);
    expect(calls.map((call) => Object.keys(call.body as object).sort())).toEqual(
      EXPECTED_STEP_REPORT.map((row) => row.bodyKeys),
    );
    expect(calls[0]?.actor).toBe("operator");
    expect(calls[1]?.actor).toBe("desk-buyer");
    expect(calls[2]?.actor).toBe("desk-buyer");
    expect(calls[0]?.body).toMatchObject({
      organizer: "desk-organizer",
      seats: ["A1"],
      policy: SHOW_POLICY,
    });
    expect(calls[1]?.body).toMatchObject({ buyer: "desk-buyer", tradeId: `trd_${eventId}` });
    expect(model.rows[0]?.operationId).toBe(`jrn:${eventId}:1:create_event`);
    expect(model.lastConfirmed).toContain("accept_trade");
    expect(model.unconfirmed).toBe("Unconfirmed request: none");
    expect(model.rows.every((row) => row.canSend === false)).toBe(true);
  });

  it("does not send while integration HTTP is unavailable", async () => {
    let calls = 0;
    const desk = httpDesk(
      integrationHttpObservation({
        state: "unavailable",
        code: "GATE_UNAVAILABLE",
        requestId: null,
        correlationId: null,
        localFileJournal: null,
        detail: "Loopback gate is unavailable (GATE_UNAVAILABLE).",
      }),
      async () => {
        calls += 1;
        throw new Error("sent");
      },
    );
    await desk.send("evt_http", "create_event");
    expect(calls).toBe(0);
    expect(desk.view("evt_http").path.kind).toBe("checking");
    await desk.probe();
    expect(desk.view("evt_http").path).toMatchObject({ kind: "unavailable", code: "GATE_UNAVAILABLE" });
    await desk.send("evt_http", "create_event");
    expect(calls).toBe(0);
    expect(desk.view("evt_http").rows.every((row) => row.canSend === false)).toBe(true);
  });

  it("treats a degraded probe as unavailable and sends nothing", async () => {
    let calls = 0;
    const desk = httpDesk(
      integrationHttpObservation({
        state: "degraded",
        code: "NOT_READY",
        requestId: "req-ready",
        correlationId: "corr-ready",
        localFileJournal: null,
        detail: "Loopback gate is degraded (NOT_READY).",
      }),
      async () => {
        calls += 1;
        return {};
      },
    );
    await desk.probe();
    await desk.send("evt_degraded", "create_event");
    expect(desk.view("evt_degraded").path).toMatchObject({ kind: "unavailable", code: "NOT_READY" });
    expect(calls).toBe(0);
  });

  it("shows a timeout as unconfirmed, keeps the last receipt, and blocks the next write", async () => {
    const eventId = "evt_timeout";
    const { desk, calls } = stubDesk(async (input, shape) => {
      if (input.action === "prepare_trade") {
        throw new ProtocolError("The exchange timed out.", "REQUEST_TIMEOUT", {
          requestId: "req-timeout",
          correlationId: "corr-timeout",
        });
      }
      return shape.invokeLocalCall(input);
    });
    await desk.send(eventId, "create_event");
    await desk.send(eventId, "prepare_trade");
    const before = calls.length;
    await desk.send(eventId, "accept_trade");
    await desk.send(eventId, "prepare_trade");
    expect(calls).toHaveLength(before);
    expect(calls.map((call) => call.action)).toEqual(["create_event", "prepare_trade"]);

    const model = desk.view(eventId);
    expect(model.rows.map((row) => row.status)).toEqual(["confirmed", "unconfirmed", "blocked"]);
    expect(model.rows[1]).toMatchObject({
      code: "REQUEST_TIMEOUT",
      requestId: "req-timeout",
      correlationId: "corr-timeout",
    });
    expect(model.rows[1]?.note).toContain("Unconfirmed");
    expect(model.rows[1]?.note).toContain("Not a rejection");
    expect(model.rows[1]?.note).not.toContain("Rejected");
    expect(model.lastConfirmed).toContain("create_event");
    expect(model.unconfirmed).toContain("prepare_trade");
    expect(model.rows.every((row) => row.canSend === false)).toBe(true);
    expect(model.rows[2]?.operationId).toBeNull();
  });

  it("words only a gate rejection as rejected and blocks the next step", async () => {
    const eventId = "evt_reject";
    const { desk, calls } = stubDesk(async () => {
      throw new GateRejectedError("refused", "EVENT_EXISTS", { requestId: "req-r", correlationId: "corr-r" }, 422);
    });
    await desk.send(eventId, "create_event");
    await desk.send(eventId, "prepare_trade");
    expect(calls.map((call) => call.action)).toEqual(["create_event"]);
    const model = desk.view(eventId);
    expect(model.rows[0]?.status).toBe("rejected");
    expect(model.rows[0]?.note).toBe("Rejected by the gate (EVENT_EXISTS).");
    expect(model.rows[1]?.status).toBe("blocked");
    expect(model.rows[2]?.status).toBe("blocked");
    expect(model.unconfirmed).toBe("Unconfirmed request: none");
  });

  it("records an invalid receipt as unconfirmed and does not send the next step", async () => {
    const eventId = "evt_invalid";
    const { desk, calls } = stubDesk(async (input, shape) => {
      const receipt = await shape.invokeLocalCall(input);
      if (!isRecord(receipt) || !isRecord(receipt.result)) {
        throw new Error("shape");
      }
      return { ...receipt, result: { ...receipt.result, extra: true } };
    });
    await desk.send(eventId, "create_event");
    await desk.send(eventId, "prepare_trade");
    expect(calls.map((call) => call.action)).toEqual(["create_event"]);
    expect(desk.view(eventId).rows[0]).toMatchObject({ status: "unconfirmed", code: "INVALID_RECEIPT" });
    expect(desk.view(eventId).rows[0]?.note).toContain("Not a rejection");
  });

  it("records an envelope with an extra key as unconfirmed with the helper gate status", async () => {
    const eventId = "evt_extra";
    const { desk } = stubDesk(async (input, shape) => {
      const receipt = await shape.invokeLocalCall(input);
      return { ...(receipt as Record<string, unknown>), extra: true };
    });
    await desk.send(eventId, "create_event");
    expect(desk.view(eventId).rows[0]).toMatchObject({ status: "unconfirmed", code: "GATE_STATUS" });
  });

  it("marks an over-long operation id as not sent and does not call the invoker", async () => {
    const eventId = "e".repeat(90);
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.send(eventId, "create_event");
    await desk.send(eventId, "create_event");
    expect(calls).toHaveLength(0);
    expect(desk.view(eventId).rows[0]?.status).toBe("not-sent");
    expect(desk.view(eventId).rows[0]?.note).toContain("Not sent");
    expect(desk.view(eventId).rows[1]?.status).toBe("blocked");
  });

  it("does not send a step out of order", async () => {
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.send("evt_order", "prepare_trade");
    expect(calls).toHaveLength(0);
    expect(desk.view("evt_order").rows[0]?.status).toBe("ready");
  });

  it("ignores a second send while the first attempt is in flight", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    const { desk } = stubDesk(async (input, shape) => {
      entered += 1;
      await gate;
      return shape.invokeLocalCall(input);
    });
    const first = desk.send("evt_flight", "create_event");
    await desk.send("evt_flight", "create_event");
    expect(entered).toBe(1);
    expect(desk.view("evt_flight").rows[0]?.status).toBe("in-flight");
    release();
    await first;
    expect(entered).toBe(1);
    expect(desk.view("evt_flight").rows[0]?.status).toBe("confirmed");
  });

  it("reset clears page-load journeys", () => {
    const { desk } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    desk.retain("evt_reset");
    expect(desk.view("").opened.map((item) => item.eventId)).toContain("evt_reset");
    desk.reset();
    expect(desk.view("").opened).toEqual([]);
  });

  it("rehydrates the original UNKNOWN and last confirmed attempt without allocating a new attempt", async () => {
    const event = "reload:booking";
    const key = "kix-journey-intent:core:stub:reload%3Abooking";
    const store = memoryStore();
    const first = stubDesk(async (input, shape) => {
      expect(JSON.parse(store.getItem(key)!)).toMatchObject({ operationId: input.operationId, step: input.action });
      const receipt = await shape.invokeLocalCall(input);
      if (input.action === "prepare_trade") throw new Error("result lost after apply");
      return receipt;
    }, store);
    await first.desk.send(event, "create_event");
    expect(store.getItem(key)).toBeNull();
    await first.desk.send(event, "prepare_trade");
    const original = store.getItem(key);

    const reloaded = stubDesk((input, shape) => shape.invokeLocalCall(input), store);
    await reloaded.desk.probe();
    for (const step of ["create_event", "prepare_trade", "accept_trade"] as const) await reloaded.desk.send(event, step);
    expect(reloaded.calls).toHaveLength(0);
    expect(reloaded.desk.view(event).rows).toMatchObject([
      { status: "confirmed", operationId: first.calls[0].operationId, receipt: null },
      { status: "unconfirmed", operationId: first.calls[1].operationId, receipt: null, code: "UNKNOWN" },
      { status: "blocked", canSend: false },
    ]);
    expect(store.getItem(key)).toBe(original);

    await reloaded.desk.send("another-booking", "create_event");
    expect(reloaded.calls).toHaveLength(1);
    const http = httpDesk(integrationHttpObservation({
      state: "up", code: null, requestId: null, correlationId: null, localFileJournal: null, detail: "reachable",
    }), async () => { throw new Error("different mode reached"); }, store);
    await http.probe();
    http.retain(event);
    expect(http.view(event).rows[0]?.canSend).toBe(true);
  });

  it.each(["booking", "organizer"] as const)("fences both desks while %s's deleted creation intent is in flight", async owner => {
    const eventId = `deleted-${owner}-intent`;
    const key = `kix-journey-intent:core:stub:${eventId}`;
    const store = memoryStore();
    vi.stubGlobal("sessionStorage", store);
    let applied!: () => void;
    let loseResponse!: () => void;
    const effect = new Promise<void>(resolve => { applied = resolve; });
    const pending = new Promise<void>(resolve => { loseResponse = resolve; });
    const lose = async (input: LocalCallInput, shape: ReturnType<typeof createStubJourneyInvoker>) => {
      await shape.invokeLocalCall(input);
      store.removeItem(key);
      applied();
      await pending;
      throw new Error("result lost after apply");
    };
    const unexpected = async () => { throw new Error("unexpected second create"); };
    const booking = stubDesk(owner === "booking" ? lose : unexpected, pageSessionStore());

    const organizerCalls: LocalCallInput[] = [];
    const organizerShape = createStubJourneyInvoker();
    const organize = createOrganizerDesk({
      protocol: { describe: () => ({ environment: "stub" }), observeTransport: async () => localStubObservation() },
      source: { source: "stub-shape", invoker: { invokeLocalCall: async (input) => {
        organizerCalls.push(input);
        return owner === "organizer" ? lose(input, organizerShape) : unexpected();
      } } },
    });
    booking.desk.retain(eventId);
    organize.retain(eventId);
    const draft = { seats: "A1", invitationQuota: "1", expectedInventoryVersion: "0", inventoryId: "inv-0", recipient: "fixture" };
    const desks = { booking: booking.desk, organizer: organize };
    const send = {
      booking: () => booking.desk.send(eventId, "create_event"),
      organizer: () => organize.sendItem(eventId, "create_event", draft),
    };
    const other = owner === "booking" ? "organizer" : "booking";
    const firstSend = send[owner]();
    await effect;
    try {
      expect(store.getItem(key)).toBeNull();
      expect(desks[owner].view(eventId).rows[0]?.status).toBe("in-flight");
      await send[other]();
      expect(booking.calls).toHaveLength(owner === "booking" ? 1 : 0);
      expect(organizerCalls).toHaveLength(owner === "organizer" ? 1 : 0);
      expect(desks[other].view(eventId).rows[0]).toMatchObject({ code: "SESSION_EVIDENCE_LOST", canSend: false });
      expect(store.getItem(key)).toBe("SESSION_EVIDENCE_LOST");
    } finally {
      loseResponse();
      await firstSend;
    }
    expect(desks[owner].view(eventId).rows[0]).toMatchObject({ status: "unconfirmed", code: "SESSION_EVIDENCE_LOST" });

    const reopened = stubDesk(unexpected, store);
    await reopened.desk.send(eventId, "create_event");
    expect(reopened.desk.view(eventId).rows[0]).toMatchObject({ code: "SESSION_EVIDENCE_LOST", canSend: false });
    expect(reopened.calls).toHaveLength(0);
  });

  it.each(["corrupt", "wrong pin", "wrong event", "invalid history", "invalid operation", "unavailable", "silent write failure"] as const)(
    "reports SESSION_EVIDENCE_LOST and sends nothing with %s storage", async (problem) => {
      const event = "invalid-storage";
      const key = `kix-journey-intent:core:stub:${event}`;
      const store = memoryStore();
      const { desk } = stubDesk(async () => { throw new Error("result lost"); }, store);
      await desk.send(event, "create_event");
      const pending = JSON.parse(store.getItem(key)!);
      const records = {
        corrupt: "{",
        "wrong pin": JSON.stringify({ ...pending, pinDigest: "incompatible" }),
        "wrong event": JSON.stringify({ ...pending, eventId: "foreign" }),
        "invalid history": JSON.stringify({ ...pending, lastConfirmed: { step: pending.step, operationId: pending.operationId } }),
        "invalid operation": JSON.stringify({ ...pending, operationId: "forged" }),
      };
      if (problem === "silent write failure") {
        store.removeItem(key);
        store.setItem = () => {};
      } else if (problem !== "unavailable") store.setItem(key, records[problem]);
      const reloaded = stubDesk((input, shape) => shape.invokeLocalCall(input), problem === "unavailable" ? null : store);
      await reloaded.desk.send(event, "create_event");
      expect(reloaded.calls).toHaveLength(0);
      expect(reloaded.desk.view(event).rows[0]).toMatchObject({ code: "SESSION_EVIDENCE_LOST", canSend: false });
    },
  );

  it("maps path status without selecting the stub for a failed probe", () => {
    const unavailable = integrationHttpObservation({
      state: "unavailable",
      code: "GATE_UNAVAILABLE",
      requestId: null,
      correlationId: null,
      localFileJournal: null,
      detail: "Loopback gate is unavailable.",
    });
    expect(journeyPathStatus("stub", null).kind).toBe("available-stub-shape");
    expect(journeyPathStatus("integration-http", null).kind).toBe("checking");
    expect(journeyPathStatus("integration-http", { ...unavailable, state: "up" }).kind).toBe("available");
    expect(journeyPathStatus("integration-http", unavailable)).toMatchObject({
      kind: "unavailable",
      code: "GATE_UNAVAILABLE",
    });
    expect(journeyPathStatus("stub", unavailable).kind).toBe("available-stub-shape");
  });
});

function stubDesk(
  handle: (input: LocalCallInput, shape: ReturnType<typeof createStubJourneyInvoker>) => Promise<unknown>,
  store: SessionStorePort | null = memoryStore(),
): { desk: JourneyDesk; calls: LocalCallInput[] } {
  const calls: LocalCallInput[] = [];
  const shape = createStubJourneyInvoker();
  const desk = createJourneyDesk({
    store,
    protocol: {
      describe: () => ({ environment: "stub" }),
      observeTransport: async () => localStubObservation(),
    },
    source: {
      source: "stub-shape",
      invoker: {
        async invokeLocalCall(input) {
          calls.push(structuredClone(input));
          return handle(input, shape);
        },
      },
    },
  });
  return { desk, calls };
}

function httpDesk(
  observation: TransportObservation,
  invoke: () => Promise<unknown>,
  store: SessionStorePort | null = memoryStore(),
): JourneyDesk {
  return createJourneyDesk({
    store,
    protocol: {
      describe: () => ({ environment: "integration-http" }),
      observeTransport: async () => observation,
    },
    source: {
      source: "integration-gate",
      invoker: {
        async invokeLocalCall() {
          return invoke();
        },
      },
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

for (const [at, step] of ["create_event", "prepare_trade", "accept_trade"].entries()) {
  it(`journey ${step}: explicit rejection preserves prior receipts and fences every activation`, async () => {
    const eventId = `edge-${at}`;
    const { desk, calls } = stubDesk(async (input, shape) => {
      if (input.action === step) throw new GateRejectedError("fixture", "FIXTURE_DECLINE",
        { requestId: "req-edge", correlationId: "corr-edge" }, 422);
      return shape.invokeLocalCall(input);
    });
    const steps = ["create_event", "prepare_trade", "accept_trade"] as const;
    for (const prior of steps.slice(0, at)) await desk.send(eventId, prior);
    const confirmed = desk.view(eventId).rows.slice(0, at);
    await desk.send(eventId, steps[at]!);
    const halted = desk.view(eventId);
    expect(halted.rows.slice(0, at)).toEqual(confirmed);
    expect(halted.rows[at]).toMatchObject({ status: "rejected", code: "FIXTURE_DECLINE",
      operationId: `jrn:${eventId}:1:${step}`, requestId: "req-edge", correlationId: "corr-edge" });
    for (const next of steps) await desk.send(eventId, next);
    expect(calls).toHaveLength(at + 1);
    expect(desk.view(eventId).rows).toEqual(halted.rows);
    expect(desk.view(eventId).lastConfirmed).toBe(halted.lastConfirmed);
    expect(desk.view(eventId).unconfirmed).toBe(halted.unconfirmed);
    expect(halted.rows.every((row) => !row.canSend)).toBe(true);
  });

  it(`journey ${step}: concurrent duplicate and completed-step replay send once`, async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { desk, calls } = stubDesk(async (input, shape) => {
      if (input.action === step) await held;
      return shape.invokeLocalCall(input);
    });
    const eventId = `flight-${at}`;
    const steps = ["create_event", "prepare_trade", "accept_trade"] as const;
    for (const prior of steps.slice(0, at)) await desk.send(eventId, prior);
    const first = desk.send(eventId, steps[at]!);
    await desk.send(eventId, steps[at]!);
    expect(desk.view(eventId).rows[at]?.status).toBe("in-flight");
    expect(calls).toHaveLength(at + 1);
    release();
    await first;
    const receipt = desk.view(eventId).rows[at];
    await desk.send(eventId, steps[at]!);
    expect(desk.view(eventId).rows[at]).toEqual(receipt);
    expect(receipt?.status).toBe("confirmed");
    expect(calls).toHaveLength(at + 1);
  });
}

for (const [at, step] of ["create_event", "prepare_trade", "accept_trade"].entries()) {
  for (const fault of ["lost", "malformed"] as const) {
    it(`journey ${step}: ${fault} response keeps the original unconfirmed identity and prior receipts`, async () => {
      const eventId = `unknown-${at}-${fault}`;
      const { desk, calls } = stubDesk(async (input, shape) => {
        if (input.action !== step) return shape.invokeLocalCall(input);
        if (fault === "lost") throw new ProtocolError("fixture lost answer", "GATE_UNAVAILABLE",
          { requestId: "req-unknown", correlationId: "corr-unknown" });
        return { ...await shape.invokeLocalCall(input) as object, extra: true };
      });
      const steps = ["create_event", "prepare_trade", "accept_trade"] as const;
      for (const prior of steps.slice(0, at)) await desk.send(eventId, prior);
      const confirmed = desk.view(eventId).rows.slice(0, at);
      await desk.send(eventId, steps[at]!);
      const halted = desk.view(eventId);
      expect(halted.rows[at]).toMatchObject({ status: "unconfirmed", code: fault === "lost" ? "GATE_UNAVAILABLE" : "GATE_STATUS",
        operationId: `jrn:${eventId}:1:${step}` });
      if (fault === "lost") expect(halted.rows[at]).toMatchObject({ requestId: "req-unknown", correlationId: "corr-unknown" });
      expect(halted.rows.slice(0, at)).toEqual(confirmed);
      for (const next of steps) await desk.send(eventId, next);
      expect(calls).toHaveLength(at + 1);
      expect(desk.view(eventId).rows).toEqual(halted.rows);
      expect(halted.rows.every((row) => !row.canSend)).toBe(true);
    });
  }
}

it.each(["booking", "organizer"] as const)("shares the creation fence when %s activates first", async first => {
  const store = memoryStore();
  const eventId = `shared-${first}`;
  const booking = stubDesk(async () => { throw new ProtocolError("lost", "REQUEST_TIMEOUT", { requestId: "req-loss", correlationId: "corr-loss" }); }, store);
  const seen: LocalCallInput[] = [];
  const organizer = () => createOrganizerDesk({
    store,
    protocol: { describe: () => ({ environment: "stub" }), observeTransport: async () => localStubObservation() },
    source: { source: "stub-shape", invoker: { async invokeLocalCall(input) {
      seen.push(input);
      throw new ProtocolError("lost", "REQUEST_TIMEOUT", { requestId: "req-loss", correlationId: "corr-loss" });
    } } },
  });
  const org = organizer();
  const draft = { seats: "A1", invitationQuota: "1", expectedInventoryVersion: "0", inventoryId: "inv-0", recipient: "fixture" };
  booking.desk.retain(eventId);
  org.retain(eventId);
  const activate = {
    booking: () => booking.desk.send(eventId, "create_event"),
    organizer: () => org.sendItem(eventId, "create_event", draft),
  };
  await Promise.all([activate[first](), activate[first === "booking" ? "organizer" : "booking"]()]);
  expect(booking.calls.length + seen.length).toBe(1);
  const owner = (booking.calls[0] ?? seen[0]).operationId;
  expect(JSON.parse(store.getItem(`kix-journey-intent:core:stub:${eventId}`)!))
    .toMatchObject({ v: 1, step: "create_event", operationId: owner, lastConfirmed: null });
  const reopened = stubDesk(async () => { throw new Error("unexpected send"); }, store);
  await reopened.desk.send(eventId, "create_event");
  expect(reopened.desk.view(eventId).rows[0]).toMatchObject({ status: "unconfirmed", operationId: owner });
  const reloadedOrg = organizer();
  await reloadedOrg.sendItem(eventId, "close_sales", draft);
  expect(reloadedOrg.view(eventId).rows[0]).toMatchObject({ status: "unconfirmed", operationId: owner });
  expect(reopened.calls).toHaveLength(0);
  expect(booking.calls.length + seen.length).toBe(1);
  await reloadedOrg.sendItem(`unrelated-${first}`, "create_event", draft);
  expect(booking.calls.length + seen.length).toBe(2);
});

it("refuses a new journey after the final safe attempt", async () => {
  const eventId = "core-final-attempt";
  const store = memoryStore();
  vi.stubGlobal("sessionStorage", store);
  writeDeskAttempt("journey", eventId, Number.MAX_SAFE_INTEGER - 1);
  const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input), store);
  await desk.send(eventId, "create_event");
  expect(calls[0].operationId).toBe(`jrn:${eventId}:${Number.MAX_SAFE_INTEGER}:create_event`);
  expect(desk.view(eventId).rows[0]?.status).toBe("confirmed");
  desk.reset();
  await desk.send(eventId, "create_event");
  expect(desk.view(eventId).rows[0]).toMatchObject({ status: "not-sent", code: "COUNTER_EXHAUSTED", operationId: null });
  expect(store.getItem(`kix-journey-intent:core:stub:${eventId}`)).toBeNull();
  expect(calls).toHaveLength(1);
});

it("does not send a booking write when storage accepts the intent but ignores the counter", async () => {
  const eventId = "core-unwritten-attempt";
  const counterKey = `kix-journey-attempt:${eventId}`;
  const intentKey = `kix-journey-intent:core:stub:${eventId}`;
  const store = memoryStore();
  store.setItem(counterKey, "1");
  const setItem = store.setItem;
  store.setItem = (key, value) => {
    if (key !== counterKey) setItem(key, value);
  };
  vi.stubGlobal("sessionStorage", store);
  const { desk, calls } = stubDesk((input, shape) => shape.invokeLocalCall(input), store);
  await desk.send(eventId, "create_event");
  expect(desk.view(eventId).rows[0]).toMatchObject({ status: "not-sent", code: "COUNTER_EXHAUSTED", operationId: null });
  expect(store.getItem(counterKey)).toBe("1");
  expect(store.getItem(intentKey)).toBeNull();
  expect(calls).toHaveLength(0);
});

it("keeps ambiguous journey history fenced across reloads", async () => {
  const store = memoryStore();
  const key = "kix-journey-intent:core:stub:x";
  const raw = JSON.stringify({ v: 1, pinDigest, mode: "stub", eventId: "x", branch: null,
    step: "prepare_trade", operationId: "jrn:x:1:prepare_trade",
    lastConfirmed: { step: "create_event", operationId: "jrn:x:1:create_event" },
  }).replace('"lastConfirmed":{', '"lastConfirmed":{"st\\u0065p":null,');
  store.setItem(key, raw);
  for (let reload = 0; reload < 2; reload++) {
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input), store);
    await desk.send("x", "create_event");
    const { rows } = desk.view("x");
    expect(rows[0]).toMatchObject({ code: "SESSION_EVIDENCE_LOST", operationId: null });
    expect(rows.some(row => row.status === "confirmed" || row.receipt != null)).toBe(false);
    expect(calls).toHaveLength(0);
    expect(store.keys()).toEqual([key]);
    expect(store.getItem(key)).toBe(raw);
  }
});
