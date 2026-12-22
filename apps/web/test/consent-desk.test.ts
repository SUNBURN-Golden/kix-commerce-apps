import { pinDigest } from "../src/booking-journey-intent";
import { memoryStore, installAttemptStorage } from "./support/session-store";
import { describe, expect, it } from "vitest";
import {
  CONSENT_AUTHORIZE_ACTOR,
  GateRejectedError,
  ProtocolError,
  createStubConsentInvoker,
  integrationHttpObservation,
  localStubObservation,
  type LocalCallInput,
  type TransportObservation,
} from "@kix/protocol-adapter";
import { consentPathStatus, createConsentDesk, type ConsentDesk, type ConsentDraft } from "../src/consent-desk";

installAttemptStorage();

const DRAFT: ConsentDraft = {
  subject: "subject-a",
  business: "desk-business",
  channel: "desk-channel",
  purpose: "desk-purpose",
  expectedConsentVersion: "0",
  allowed: "true",
};

describe("consent desk", () => {
  it("keeps the consent intent fenced when an in-flight subscriber throws", async () => {
    const eventId = "consent-throwing-subscriber";
    const store = memoryStore();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { desk, calls } = stubDesk(async () => {
      await gate;
      throw new ProtocolError("lost response", "REQUEST_TIMEOUT", {
        requestId: "req-subscriber", correlationId: "corr-subscriber",
      });
    }, store);
    desk.retain(eventId);
    desk.subscribe(() => {
      if (desk.view(eventId).rows[0]?.status === "in-flight") throw new Error("subscriber failed");
    });
    const statuses: (string | undefined)[] = [];
    desk.subscribe(() => statuses.push(desk.view(eventId).rows[0]?.status));

    const sending = desk.send(eventId, "set_consent", DRAFT);
    const reopened = stubDesk((input, shape) => shape.invokeLocalCall(input), store);
    await reopened.desk.send(eventId, "set_consent", DRAFT);
    release();
    await sending;
    expect(desk.view(eventId).rows[0]).toMatchObject({ status: "unconfirmed", code: "REQUEST_TIMEOUT" });
    expect(reopened.calls).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(statuses).toEqual(["in-flight", "unconfirmed"]);
    const recovered = stubDesk((input, shape) => shape.invokeLocalCall(input), store);
    await recovered.desk.send(eventId, "set_consent", DRAFT);
    expect(recovered.calls).toHaveLength(0);
  });

  it("owns submitted scopes and typed outcomes, independent of drafts and snapshot mutations", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { desk } = stubDesk(async (input, shape) => { await gate; return shape.invokeLocalCall(input); });
    const draft = { ...DRAFT };
    const sending = desk.send("owned-evidence", "set_consent", draft);
    draft.subject = "changed"; draft.channel = "changed";
    expect(desk.getSnapshot().events[0]?.evidence[0]).toMatchObject({ status: "in-flight", scope: { subject: DRAFT.subject, channel: DRAFT.channel }, result: null });
    release(); await sending;
    const snapshot = desk.getSnapshot();
    const saved = structuredClone(snapshot.events[0]?.evidence);
    snapshot.events[0]!.evidence[0]!.scope.subject = "mutated";
    snapshot.events[0]!.evidence[0]!.result!.consentVersion = 123;
    desk.retain("publish-again");
    expect(desk.getSnapshot().events[0]?.evidence).toEqual(saved);
    expect(saved?.[0]).toMatchObject({ status: "confirmed", result: { allowed: true, consentVersion: 1 }, expectedConsentVersion: 0 });
    desk.reset(); expect(desk.getSnapshot().events).toEqual([]);
  });
  it("keeps all authorization evidence after further consent updates and owns snapshot fields", async () => {
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    const eventId = "repeat-authorize";
    await desk.send(eventId, "set_consent", DRAFT);
    await desk.send(eventId, "authorize_marketing", DRAFT);
    const original = structuredClone(desk.getSnapshot().events[0]?.history);
    await desk.send(eventId, "set_consent", { ...DRAFT, expectedConsentVersion: "1" });
    expect(desk.getSnapshot().events[0]?.rows[1]).toMatchObject({ operationId: null, receipt: null });
    expect(desk.getSnapshot().events[0]?.lastConfirmed).toContain(calls[2]?.operationId);
    await desk.send(eventId, "authorize_marketing", { ...DRAFT, expectedConsentVersion: "1" });
    const event = desk.getSnapshot().events[0];
    expect(event?.history.map((row) => row.operationId)).toEqual(calls.map((call) => call.operationId));
    expect(event?.history.slice(0, 2)).toEqual(original);
    const saved = structuredClone(event?.history);
    const field = event?.history[0]?.receipt?.[0];
    if (!field) throw new Error("missing receipt field");
    field.value = "caller-mutated";
    const currentField = event?.rows[0]?.receipt?.[0];
    if (!currentField) throw new Error("missing current receipt field");
    currentField.value = "caller-mutated";
    desk.retain("another-event");
    expect(desk.getSnapshot().events[0]?.history).toEqual(saved);
    desk.reset();
    expect(desk.getSnapshot().events).toEqual([]);
  });


  it.each(["success", "unknown", "rejected", "not-sent"] as const)(
    "retains the first receipt when a successor is pending then %s", async (result) => {
      const eventId = `repeat-${result}`;
      let release = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const { desk, calls } = stubDesk(async (input, shape) => {
        if (calls.length === 2) {
          await gate;
          if (result === "unknown") throw new ProtocolError("lost response", "REQUEST_TIMEOUT", {
            requestId: "req-second", correlationId: "corr-second",
          });
          if (result === "rejected") throw new GateRejectedError("refused", "FIXTURE_REJECTED", {
            requestId: "req-second", correlationId: "corr-second",
          }, 422);
        }
        return shape.invokeLocalCall(input);
      });
      await desk.send(eventId, "set_consent", DRAFT);
      const firstSnapshot = desk.getSnapshot();
      const first = structuredClone(firstSnapshot.events[0]?.history[0]);
      expect(first?.status).toBe("confirmed");
      const submitted = { ...DRAFT, allowed: "false", expectedConsentVersion: result === "not-sent" ? "invalid" : "1" };
      const sending = desk.send(eventId, "set_consent", submitted);
      const pending = desk.getSnapshot().events[0];
      if (result !== "not-sent") {
        expect(pending?.rows[0]).toMatchObject({ status: "in-flight", receipt: null,
          code: null, requestId: null, correlationId: null });
        expect(pending?.history).toEqual([first]);
        expect(pending?.lastConfirmed).toContain(first?.operationId);
      }
      release();
      await sending;
      const completed = desk.getSnapshot().events[0];
      expect(completed?.history).toHaveLength(2);
      expect(completed?.history[0]).toEqual(first);
      expect(firstSnapshot.events[0]?.history[0]).toEqual(first);
      const second = completed?.history[1];
      expect(second?.operationId).not.toBe(first?.operationId);
      expect(second?.status).toBe(result === "success" ? "confirmed" : result === "unknown" ? "unconfirmed" : result);
      expect(completed?.history.every((row) => !row.canSend)).toBe(true);
      expect(calls).toHaveLength(result === "not-sent" ? 1 : 2);
      if (result === "success") {
        expect(second?.receipt).not.toBeNull();
        expect(completed?.lastConfirmed).toContain(second?.operationId);
        expect(first?.receipt).toContainEqual({ key: "allowed", value: "true" });
        expect(second?.receipt).toContainEqual({ key: "allowed", value: "false" });
      } else {
        expect(second?.receipt).toBeNull();
        expect(completed?.lastConfirmed).toContain(first?.operationId);
        expect(second?.requestId).toBe(result === "not-sent" ? null : "req-second");
        expect(second?.correlationId).toBe(result === "not-sent" ? null : "corr-second");
        const before = calls.length;
        await desk.send(eventId, "set_consent", DRAFT);
        expect(calls).toHaveLength(before);
        expect(desk.getSnapshot().events[0]?.history).toEqual(completed?.history);
      }
    },
  );


  it("confirms set_consent and authorize_marketing on the stub-shape invoker", async () => {
    const eventId = "show_lanterns";
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.probe();
    await desk.send(eventId, "set_consent", DRAFT);
    await desk.send(eventId, "authorize_marketing", DRAFT);
    const model = desk.viewWith(eventId, DRAFT);
    expect(model.path.kind).toBe("available-stub-shape");
    expect(model.rows.map((row) => row.status)).toEqual(["confirmed", "confirmed"]);
    expect(model.rows[0]?.canSend).toBe(true);
    expect(model.rows[1]?.canSend).toBe(false);
    expect(calls.map((call) => call.action)).toEqual(["set_consent", "authorize_marketing"]);
    expect(calls[0]?.actor).toBe("subject-a");
    expect(calls[1]?.actor).toBe(CONSENT_AUTHORIZE_ACTOR);
    expect(calls[0]?.body).toMatchObject({
      eventId,
      allowed: true,
      business: "desk-business",
      channel: "desk-channel",
      purpose: "desk-purpose",
      expectedConsentVersion: 0,
    });
    expect(calls[0]?.body).not.toHaveProperty("subject");
    expect(model.rows[0]?.operationId).toBe(`cns:${eventId}:1:set_consent`);
    expect(model.rows[1]?.operationId).toBe(`cns:${eventId}:1:authorize_marketing`);
    expect(model.lastConfirmed).toContain("authorize_marketing");
    expect(model.unconfirmed).toBe("Unconfirmed request: none");
    expect(model.rows[1]?.receipt?.find((field) => field.key === "networkSendPerformed")?.value).toBe("false");
    expect(model.rows[1]?.note).toContain("Not from the gate");
  });

  it("fences authorize_marketing before set_consent and sends nothing", async () => {
    const eventId = "show_order";
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.send(eventId, "authorize_marketing", DRAFT);
    expect(calls).toHaveLength(0);
    const model = desk.viewWith(eventId, DRAFT);
    expect(model.rows[0]?.status).toBe("ready");
    expect(model.rows[1]?.note).toContain("out-of-order");
    expect(model.rows[1]?.canSend).toBe(true);
  });

  it("marks a blank field as not sent and blocks the next row", async () => {
    const eventId = "show_blank";
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.send(eventId, "set_consent", { ...DRAFT, business: "" });
    await desk.send(eventId, "authorize_marketing", DRAFT);
    expect(calls).toHaveLength(0);
    const model = desk.viewWith(eventId, DRAFT);
    expect(model.rows[0]?.status).toBe("not-sent");
    expect(model.rows[0]?.note).toContain("Not sent");
    expect(model.rows[1]?.status).toBe("blocked");
    expect(model.rows.every((row) => row.canSend === false)).toBe(true);
  });

  it("words only a gate rejection as rejected and blocks the next row", async () => {
    const eventId = "show_reject";
    const { desk, calls } = stubDesk(async () => {
      throw new GateRejectedError("refused", "STALE_CONSENT_VERSION", { requestId: "req-r", correlationId: "corr-r" }, 422);
    });
    await desk.send(eventId, "set_consent", DRAFT);
    await desk.send(eventId, "authorize_marketing", DRAFT);
    expect(calls).toHaveLength(1);
    const model = desk.viewWith(eventId, DRAFT);
    expect(model.rows[0]?.status).toBe("rejected");
    expect(model.rows[0]?.note).toBe("Rejected by the gate (STALE_CONSENT_VERSION).");
    expect(model.rows[1]?.status).toBe("blocked");
  });

  it("shows a timeout as unconfirmed and blocks authorize", async () => {
    const eventId = "show_timeout";
    const { desk, calls } = stubDesk(async () => {
      throw new ProtocolError("The exchange timed out.", "REQUEST_TIMEOUT", {
        requestId: "req-timeout",
        correlationId: "corr-timeout",
      });
    });
    await desk.send(eventId, "set_consent", DRAFT);
    await desk.send(eventId, "authorize_marketing", DRAFT);
    expect(calls.map((call) => call.action)).toEqual(["set_consent"]);
    const model = desk.viewWith(eventId, DRAFT);
    expect(model.rows.map((row) => row.status)).toEqual(["unconfirmed", "blocked"]);
    expect(model.rows[0]?.note).toContain("Unconfirmed");
    expect(model.rows[0]?.note).toContain("Not a rejection");
    expect(model.unconfirmed).toContain("set_consent");
    expect(model.lastConfirmed).toBe("Last confirmed receipt: none");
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
    await desk.send("show_http", "set_consent", DRAFT);
    expect(calls).toBe(0);
    expect(desk.viewWith("show_http", DRAFT).path.kind).toBe("checking");
    await desk.probe();
    expect(desk.viewWith("show_http", DRAFT).path).toMatchObject({ kind: "unavailable", code: "GATE_UNAVAILABLE" });
    await desk.send("show_http", "set_consent", DRAFT);
    expect(calls).toBe(0);
    expect(desk.viewWith("show_http", DRAFT).rows.every((row) => row.canSend === false)).toBe(true);
  });

  it("sends a further set_consent on a new attempt id", async () => {
    const eventId = "show_withdraw";
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.send(eventId, "set_consent", DRAFT);
    await desk.send(eventId, "authorize_marketing", DRAFT);
    await desk.send(eventId, "set_consent", { ...DRAFT, allowed: "false", expectedConsentVersion: "1" });
    expect(calls.map((call) => call.action)).toEqual(["set_consent", "authorize_marketing", "set_consent"]);
    expect(calls[2]?.operationId).toBe(`cns:${eventId}:2:set_consent`);
    expect(calls[2]?.body).toMatchObject({ allowed: false, expectedConsentVersion: 1 });
    expect(desk.viewWith(eventId, DRAFT).rows[0]?.status).toBe("confirmed");
    expect(desk.viewWith(eventId, DRAFT).rows[1]?.status).toBe("ready");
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
    const first = desk.send("show_flight", "set_consent", DRAFT);
    await desk.send("show_flight", "set_consent", DRAFT);
    expect(entered).toBe(1);
    expect(desk.viewWith("show_flight", DRAFT).rows[0]?.status).toBe("in-flight");
    release();
    await first;
    expect(entered).toBe(1);
    expect(desk.viewWith("show_flight", DRAFT).rows[0]?.status).toBe("confirmed");
  });

  it("asks for an event id before it sends", async () => {
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    await desk.send("", "set_consent", DRAFT);
    expect(calls).toHaveLength(0);
    expect(desk.viewWith("", DRAFT).rows[0]?.note).toContain("Enter an event id");
  });

  it("reset clears page-load events", () => {
    const { desk } = stubDesk(async (input, shape) => shape.invokeLocalCall(input));
    desk.retain("show_reset");
    expect(desk.viewWith("", DRAFT).opened.map((item) => item.eventId)).toContain("show_reset");
    desk.reset();
    expect(desk.viewWith("", DRAFT).opened).toEqual([]);
  });

  it("maps path status without selecting the stub for a failed probe", () => {
    const unavailable = integrationHttpObservation({
      state: "unavailable",
      code: "GATE_UNAVAILABLE",
      requestId: null,
      correlationId: null,
      localFileJournal: null,
      detail: "Loopback gate is unavailable.",
    });
    expect(consentPathStatus("stub", null).kind).toBe("available-stub-shape");
    expect(consentPathStatus("integration-http", null).kind).toBe("checking");
    expect(consentPathStatus("integration-http", { ...unavailable, state: "up" }).kind).toBe("available");
    expect(consentPathStatus("integration-http", unavailable)).toMatchObject({
      kind: "unavailable",
      code: "GATE_UNAVAILABLE",
    });
    expect(consentPathStatus("stub", unavailable).kind).toBe("available-stub-shape");
  });
});

function stubDesk(
  handle: (input: LocalCallInput, shape: ReturnType<typeof createStubConsentInvoker>) => Promise<unknown>,
  store = memoryStore(),
): { desk: ConsentDesk; calls: LocalCallInput[] } {
  const calls: LocalCallInput[] = [];
  const shape = createStubConsentInvoker();
  const desk = createConsentDesk({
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

function httpDesk(observation: TransportObservation, invoke: () => Promise<unknown>): ConsentDesk {
  return createConsentDesk({
    store: memoryStore(),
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

it.each(["confirmed", "lost"] as const)("uses matching consent from an earlier subject attempt when authorization is %s", async outcome => {
  const eventId = `consent-older-${outcome}`;
  const key = `kix-consent-intent:stub:${eventId}`;
  const store = memoryStore();
  const { desk, calls } = stubDesk(async (input, shape) => {
    const receipt = await shape.invokeLocalCall(input);
    if (input.action === "authorize_marketing" && outcome === "lost") {
      throw new ProtocolError("lost", "REQUEST_TIMEOUT", { requestId: "req-loss", correlationId: "corr-loss" });
    }
    return receipt;
  }, store);
  await desk.send(eventId, "set_consent", DRAFT);
  await desk.send(eventId, "set_consent", { ...DRAFT, subject: "subject-b" });
  await desk.send(eventId, "authorize_marketing", { ...DRAFT, expectedConsentVersion: "1" });

  const consentId = `cns:${eventId}:1:set_consent`;
  const authorizationId = `cns:${eventId}:2:authorize_marketing`;
  expect(calls.map((call) => call.operationId)).toEqual([
    consentId, `cns:${eventId}:2:set_consent`, authorizationId,
  ]);
  expect(desk.getSnapshot().events[0]?.evidence[2]).toMatchObject({
    operationId: authorizationId, consentOperationId: consentId, scope: { subject: DRAFT.subject },
    status: outcome === "confirmed" ? "confirmed" : "unconfirmed",
  });
  if (outcome === "confirmed") {
    expect(store.getItem(key)).toBeNull();
  } else {
    const reopened = stubDesk((input, shape) => shape.invokeLocalCall(input), store);
    await reopened.desk.send(eventId, "set_consent", DRAFT);
    expect(reopened.calls).toHaveLength(0);
    expect(reopened.desk.view(eventId).rows).toMatchObject([
      { status: "confirmed", operationId: consentId, receipt: null },
      { status: "unconfirmed", operationId: authorizationId, code: "UNKNOWN" },
    ]);
  }
});

it("retains scope-bound consent history and holds a mounted desk and a reload", async () => {
  const eventId = "consent-intent-shared";
  const key = `kix-consent-intent:stub:${eventId}`;
  const store = memoryStore();
  const first = stubDesk(async (input, shape) => {
    if (input.action === "authorize_marketing") throw new ProtocolError("lost", "REQUEST_TIMEOUT", { requestId: "req-loss", correlationId: "corr-loss" });
    return shape.invokeLocalCall(input);
  }, store);
  const second = stubDesk(async (input, shape) => shape.invokeLocalCall(input), store);
  second.desk.retain(eventId);
  await first.desk.send(eventId, "set_consent", DRAFT);
  await first.desk.send(eventId, "authorize_marketing", DRAFT);
  const raw = store.getItem(key)!;
  expect(JSON.parse(raw)).toMatchObject({
    v: 1, desk: "consent", scope: eventId, step: "authorize_marketing", operationId: first.calls[1].operationId,
    scopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    lastConfirmed: { step: "set_consent", operationId: first.calls[0].operationId },
  });
  for (const value of [DRAFT.subject, DRAFT.business, DRAFT.channel, DRAFT.purpose, "expectedConsentVersion", "allowed"]) {
    expect(raw).not.toContain(value);
  }
  await second.desk.send(eventId, "set_consent", DRAFT);
  expect(second.calls).toHaveLength(0);
  const reopened = stubDesk(async (input, shape) => shape.invokeLocalCall(input), store);
  await reopened.desk.send(eventId, "authorize_marketing", DRAFT);
  expect(reopened.desk.view(eventId).rows).toMatchObject([{ status: "confirmed" }, { status: "unconfirmed" }]);
  expect(reopened.desk.view(eventId).lastConfirmed).toContain(first.calls[0].operationId);
  expect(reopened.calls).toHaveLength(0);
  await reopened.desk.send("consent-intent-independent", "set_consent", DRAFT);
  expect(reopened.calls).toHaveLength(1);
  expect(store.getItem(key)).toBe(raw);
});

it("refuses dispatch when the consent write-ahead read-back is truncated", async () => {
  const store = memoryStore();
  const set = store.setItem;
  store.setItem = (key, raw) => set(key, raw.slice(0, -1));
  const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input), store);
  await desk.send("consent-write-refused", "set_consent", DRAFT);
  expect(desk.view("consent-write-refused").rows[0]).toMatchObject({ status: "not-sent", code: "SESSION_EVIDENCE_LOST" });
  expect(calls).toHaveLength(0);
});

it("keeps ambiguous consent history fenced across reloads", async () => {
  const store = memoryStore();
  const key = "kix-consent-intent:stub:x";
  const raw = JSON.stringify({ v: 1, pinDigest, mode: "stub", desk: "consent", scope: "x", scopeDigest: "a".repeat(64),
    step: "authorize_marketing", operationId: "cns:x:1:authorize_marketing",
    lastConfirmed: { step: "set_consent", operationId: "cns:x:1:set_consent" },
  }).replace('"lastConfirmed":{', '"lastConfirmed":{"st\\u0065p":null,');
  store.setItem(key, raw);
  for (let reload = 0; reload < 2; reload++) {
    const { desk, calls } = stubDesk(async (input, shape) => shape.invokeLocalCall(input), store);
    await desk.send("x", "set_consent", DRAFT);
    const { rows } = desk.view("x");
    expect(rows[0]).toMatchObject({ code: "SESSION_EVIDENCE_LOST", operationId: null });
    expect(rows.some(row => row.status === "confirmed" || row.receipt != null)).toBe(false);
    expect(calls).toHaveLength(0);
    expect(store.keys()).toEqual([key]);
    expect(store.getItem(key)).toBe(raw);
  }
});
