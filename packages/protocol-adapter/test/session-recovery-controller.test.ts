import { describe, expect, it } from "vitest";
import {
  JOURNEY_IDENTITY_DESK_ACTOR,
  JourneyIdentityController,
  SESSION_JOURNAL_KEY,
  SESSION_JOURNAL_QUARANTINE_KEY,
  SessionRecoveryController,
  createNotBoundJourneyIdentity,
  createStubJourneyIdentity,
  identitySender,
  openSessionJournal,
  type JourneyIdentityPort,
  type JourneyIdentityScenario,
  type SessionJournal,
  type SessionSender,
} from "../src/index.js";
import { duplicateMember, invalidCounterFixtures, journalBlob, journalRecord, MAX_COUNTER as M } from "./support/session-journal-fixtures.js";
import { FakeSessionStore } from "./support/fake-session-store.js";

interface Spy {
  submits: number;
}

/** One page load: a stub source, an identity controller, a journal over the shared store, and the recovery controller. */
async function load(store: FakeSessionStore, spy: Spy, scenario: JourneyIdentityScenario = "attach-lost") {
  const stub = createStubJourneyIdentity({ scenario });
  const port: JourneyIdentityPort = {
    environment: stub.environment,
    source: stub.source,
    scenario: stub.scenario,
    currentGeneration: () => stub.currentGeneration(),
    read: (request) => stub.read(request),
    submit: (request) => {
      spy.submits += 1;
      return stub.submit(request);
    },
    rotateCut: () => stub.rotateCut(),
    deliverHeld: () => stub.deliverHeld(),
    deliverLate: () => stub.deliverLate(),
  };
  const identity = new JourneyIdentityController(port, { actorRef: JOURNEY_IDENTITY_DESK_ACTOR, role: "operator" });
  await identity.refresh();
  const journal = openSessionJournal(store);
  const controller = new SessionRecoveryController(journal, identitySender(identity, { bound: true }), identity.state().context.key);
  return { stub, identity, journal, controller };
}

const FIRST = "obs-0001";
const SECOND = "obs-0002";

describe("session recovery controller", () => {
  it("writes the intent before the send and settles after", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, journal } = await load(store, spy, "clean");
    const seen: string[] = [];
    controller.subscribe(() => seen.push(journal.records()[0]?.outcome ?? "none"));
    const result = await controller.run(FIRST);
    expect(result).toMatchObject({ kind: "CONFIRMED", record: { intentRef: "intent-1", outcome: "CONFIRMED" } });
    expect(seen[0]).toBe("IN_FLIGHT");
    expect(spy.submits).toBe(1);
    expect(controller.state().counters).toMatchObject({ sent: 1, fenced: 0, notSent: 0 });
  });

  it("sends nothing when a subscriber resumes after the write-ahead record", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, journal, stub } = await load(store, spy, "clean");
    const unsubscribe = controller.subscribe(() => {
      if (journal.records()[0]?.outcome === "IN_FLIGHT") {
        unsubscribe();
        controller.resume();
      }
    });

    const fence = { reason: "unresolved", intentRef: "intent-1", code: "TAB_RESUMED", inFlight: false };
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence });
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence });
    expect(controller.state().counters).toMatchObject({ sent: 0, fenced: 2, recoveredUnknown: 1 });
    expect(controller.state().observations).toEqual([]);
    expect(spy.submits).toBe(0);
    expect(stub.effects().attaches).toBe(0);

    const reopened = await load(store, spy, "clean");
    expect(await reopened.controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence });
    expect(spy.submits).toBe(0);
  });

  it("sends nothing when a subscriber installs a quarantine marker after begin", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, stub } = await load(store, spy, "clean");
    const unsubscribe = controller.subscribe(() => {
      unsubscribe();
      store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, journalBlob());
    });

    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "LOST_DURING_SESSION" } });
    expect(controller.state().counters).toMatchObject({ sent: 0, fenced: 1 });
    expect(spy.submits).toBe(0);
    expect(stub.effects().attaches).toBe(0);
  });

  it.each(["after begin reads the marker", "during primary readback"])("fences with zero sends when quarantine is installed %s", async timing => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, stub } = await load(store, spy, "clean");
    const marker = journalBlob({ loads: 2, nextSeq: 2 }, [{ ...journalRecord, scope: "other-scope", loadNo: 2 }]);
    const get = store.getItem.bind(store);
    let markerReads = 0;
    let installed = false;
    store.getItem = key => {
      const value = get(key);
      // run() verifies once before begin() performs its own verification.
      if (key === SESSION_JOURNAL_QUARANTINE_KEY) markerReads += 1;
      const afterBeginMarkerRead = timing === "after begin reads the marker" && key === SESSION_JOURNAL_QUARANTINE_KEY && markerReads === 2;
      const duringReadback = timing === "during primary readback" && key === SESSION_JOURNAL_KEY && value?.includes("intent-1");
      if (!installed && (afterBeginMarkerRead || duringReadback)) {
        installed = true;
        store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, marker);
      }
      return value;
    };

    const fenced = { kind: "FENCED", fence: { reason: "evidence-lost", cause: "LOST_DURING_SESSION" } };
    expect(await controller.run(FIRST)).toEqual(fenced);
    expect(installed).toBe(true);
    expect(await controller.run(SECOND)).toEqual(fenced);
    expect(controller.state().counters).toMatchObject({ sent: 0, fenced: 2, notSent: 0 });
    expect(spy.submits).toBe(0);
    expect(stub.effects().attaches).toBe(0);

    store.data.set(SESSION_JOURNAL_KEY, journalBlob());
    const reopened = openSessionJournal(store);
    expect(reopened.status()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
    expect(reopened.records()).toMatchObject([
      { scope: "other-scope", outcome: "UNKNOWN" },
      { scope: "sub-0001", outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
    ]);
    expect([reopened.load(), reopened.nextSeq()]).toEqual([2, 2]);
  });

  it("recovers a lost answer as UNKNOWN after a reload and sends nothing", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const first = await load(store, spy);
    const lost = await first.controller.run(FIRST);
    expect(lost).toMatchObject({ kind: "UNKNOWN", record: { outcome: "UNKNOWN", code: "RESPONSE_LOST" } });
    expect(spy.submits).toBe(1);

    const second = await load(store, spy);
    expect(spy.submits).toBe(1);
    expect(second.controller.state().counters.sent).toBe(0);
    const fence = second.controller.gateFor(FIRST);
    expect(fence).toMatchObject({ reason: "unresolved", earlierLoad: true, inFlight: false });
    expect(await second.controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "unresolved" } });
    expect(spy.submits).toBe(1);
    expect(second.controller.state()).toMatchObject({ exactlyOnceClaimed: false, durableAcrossStorageLoss: false });
  });

  it("recovers an intent that was in flight at reload as UNKNOWN with no resend", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const first = await load(store, spy, "held-response");
    const pending = first.controller.run(FIRST);
    await Promise.resolve();
    expect(first.journal.records()[0]?.outcome).toBe("IN_FLIGHT");
    // The page goes away here: the second load opens the same store.
    const second = await load(store, spy, "held-response");
    expect(second.journal.records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" });
    expect(second.controller.state().counters.recoveredUnknown).toBe(1);
    expect(await second.controller.run(FIRST)).toMatchObject({ kind: "FENCED" });
    expect(spy.submits).toBe(1);
    first.stub.deliverHeld();
    await pending;
  });

  it("keeps a late answer on its own scope when a fork reused the intent reference", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    openSessionJournal(store);
    const older = store.getItem(SESSION_JOURNAL_KEY)!;
    const first = await load(store, spy);
    const lost = await first.controller.run(FIRST);
    expect(lost).toMatchObject({ kind: "UNKNOWN", record: { intentRef: "intent-1" } });

    store.data.set(SESSION_JOURNAL_KEY, older);
    const second = await load(store, spy, "held-response");
    const pending = second.controller.run(SECOND);
    const begun = second.journal.records()[0]!;
    expect(begun).toMatchObject({ intentRef: "intent-1", outcome: "IN_FLIGHT" });
    expect(first.journal.verify().kind).toBe("evidence-lost");
    second.stub.deliverHeld();
    expect(await pending).toMatchObject({
      kind: "UNKNOWN",
      record: { ...begun, outcome: "UNKNOWN", code: "JOURNAL_SETTLE_FAILED" },
      observed: "confirmed",
    });
    expect(await second.controller.run(SECOND)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost" } });
    expect(spy.submits).toBe(2);
  });

  it("holds the scope and sends nothing new or compensating after an UNKNOWN, but lets another scope through", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const first = await load(store, spy);
    await first.controller.run(FIRST);
    const second = await load(store, spy);
    for (let i = 0; i < 5; i += 1) {
      expect(await second.controller.run(FIRST)).toMatchObject({ kind: "FENCED" });
    }
    expect(spy.submits).toBe(1);
    expect(second.stub.effects().attaches).toBe(0);
    expect(second.controller.state().counters).toMatchObject({ sent: 0, fenced: 5 });
    const other = await second.controller.run(SECOND);
    expect(other.kind).not.toBe("FENCED");
    expect(spy.submits).toBe(2);
    // Intent numbers continue across loads.
    expect(second.journal.records().map((r) => r.intentRef)).toEqual(["intent-1", "intent-2"]);
  });

  it("shows a confirmed record from an earlier load as history that lifts no fence", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const first = await load(store, spy, "clean");
    expect(await first.controller.run(FIRST)).toMatchObject({ kind: "CONFIRMED" });
    const second = await load(store, spy, "clean");
    const state = second.controller.state();
    expect(state.records[0]).toMatchObject({ outcome: "CONFIRMED", loadNo: 1 });
    expect(state.load).toBe(2);
    expect(spy.submits).toBe(1);
    expect(state.counters.sent).toBe(0);
  });

  it("refuses to send when the write-ahead record is refused", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, journal } = await load(store, spy, "clean");
    store.quota = 5;
    const result = await controller.run(FIRST);
    expect(result).toMatchObject({ kind: "NOT_SENT", reason: "write-refused" });
    expect(spy.submits).toBe(0);
    expect(journal.records()).toHaveLength(0);
    expect(controller.state().counters).toMatchObject({ sent: 0, notSent: 1 });
  });

  it("locks the scope UNKNOWN when the answer cannot be recorded, keeps the answer in memory only, and stays locked after a reload", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller } = await load(store, spy, "clean");
    const original = store.setItem.bind(store);
    let writes = 0;
    store.setItem = (key, value) => {
      writes += 1;
      // The first write (the intent) lands; every later write fails.
      if (writes > 1) {
        throw new Error("QuotaExceededError");
      }
      original(key, value);
    };
    const result = await controller.run(FIRST);
    expect(result).toMatchObject({ kind: "UNKNOWN", observed: "confirmed", record: { outcome: "UNKNOWN", code: "JOURNAL_SETTLE_FAILED" } });
    expect(controller.state().observations).toEqual([{ intentRef: "intent-1", observed: "confirmed", code: null }]);
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "unresolved", code: "JOURNAL_SETTLE_FAILED" } });
    store.setItem = original;
    const second = await load(store, spy, "clean");
    expect(await second.controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "unresolved" } });
    expect(spy.submits).toBe(1);
  });

  it("holds every write when the journal is lost, and issues no new reference", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const first = await load(store, spy, "clean");
    await first.controller.run(FIRST);
    store.data.set("kix-session-journal", "{broken");
    const second = await load(store, spy, "clean");
    expect(second.controller.state().status).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
    expect(await second.controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "CORRUPT" } });
    expect(await second.controller.run(SECOND)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost" } });
    expect(spy.submits).toBe(1);
    expect(second.journal.nextSeq()).toBe(0);
    expect(second.controller.state().records).toEqual([]);
  });

  it("locks the session when the store is cleared mid-session", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller } = await load(store, spy, "clean");
    store.data.clear();
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "LOST_DURING_SESSION" } });
    expect(spy.submits).toBe(0);
  });

  it("keeps the hold after a reload when the store was cleared and then checked mid-session", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const first = await load(store, spy);
    expect(await first.controller.run(FIRST)).toMatchObject({ kind: "UNKNOWN" });
    store.data.clear();
    first.controller.verify();
    const second = await load(store, spy);
    expect(second.controller.gateFor(FIRST)).toMatchObject({ reason: "evidence-lost", cause: "LOST_DURING_SESSION" });
    expect(await second.controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "LOST_DURING_SESSION" } });
    expect(await second.controller.run(SECOND)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "LOST_DURING_SESSION" } });
    expect(spy.submits).toBe(1);
    expect(second.stub.effects().attaches).toBe(0);
    expect(second.journal.nextSeq()).toBe(0);
  });

  it("records a store cleared while a send was in flight as an UNKNOWN the page cannot persist", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, stub } = await load(store, spy, "held-response");
    const pending = controller.run(FIRST);
    await Promise.resolve();
    store.data.clear();
    stub.deliverHeld();
    const result = await pending;
    expect(result).toMatchObject({ kind: "UNKNOWN", record: { code: "JOURNAL_SETTLE_FAILED" } });
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED" });
    expect(spy.submits).toBe(1);
    const reopened = await load(store, spy);
    expect(await reopened.controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "LOST_DURING_SESSION" } });
    expect(spy.submits).toBe(1);
    expect(reopened.controller.state().records).toEqual([]);
  });

  it("turns an in-flight intent UNKNOWN on a tab resume, and a later answer is evidence only", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, stub, journal } = await load(store, spy, "held-response");
    const pending = controller.run(FIRST);
    await Promise.resolve();
    expect(controller.resume()).toBe(1);
    expect(journal.records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "TAB_RESUMED" });
    expect(controller.state().counters.recoveredUnknown).toBe(1);
    stub.deliverHeld();
    const result = await pending;
    expect(result).toMatchObject({ kind: "UNKNOWN", record: { outcome: "UNKNOWN", code: "TAB_RESUMED" } });
    expect(journal.records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "TAB_RESUMED" });
    expect(controller.state().observations).toHaveLength(1);
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED" });
    expect(spy.submits).toBe(1);
  });

  it("serialises a second write on the same scope while the first is in flight", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const { controller, stub } = await load(store, spy, "held-response");
    const pending = controller.run(FIRST);
    await Promise.resolve();
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "unresolved", inFlight: true } });
    stub.deliverHeld();
    await pending;
    expect(spy.submits).toBe(1);
  });

  it("refuses the next write when the journal is full, with no eviction", async () => {
    const store = new FakeSessionStore();
    const spy: Spy = { submits: 0 };
    const stub = createStubJourneyIdentity({ scenario: "clean" });
    const identity = new JourneyIdentityController(stub, { actorRef: JOURNEY_IDENTITY_DESK_ACTOR, role: "operator" });
    await identity.refresh();
    const journal = openSessionJournal(store, { budget: { maxRecords: 1, maxBytes: 12288 } });
    const base = identitySender(identity, { bound: true });
    const sender: SessionSender = { ...base, send: (target, ref) => { spy.submits += 1; return base.send(target, ref); } };
    const controller = new SessionRecoveryController(journal, sender, identity.state().context.key);
    expect(await controller.run(FIRST)).toMatchObject({ kind: "CONFIRMED" });
    await identity.refresh();
    expect(await controller.run(SECOND)).toMatchObject({ kind: "NOT_SENT", reason: "journal-full" });
    expect(spy.submits).toBe(1);
    expect(journal.records()).toHaveLength(1);
  });

  it("keeps the not-bound reason and records nothing on integration-http", async () => {
    const store = new FakeSessionStore();
    const identity = new JourneyIdentityController(createNotBoundJourneyIdentity(), { actorRef: JOURNEY_IDENTITY_DESK_ACTOR, role: "operator" });
    await identity.refresh();
    const journal: SessionJournal = openSessionJournal(store);
    const controller = new SessionRecoveryController(journal, identitySender(identity, { bound: false }), identity.state().context.key);
    expect(await controller.run(FIRST)).toMatchObject({ kind: "FENCED", fence: { reason: "not-bound" } });
    expect(journal.records()).toEqual([]);
  });

  it("offers no resend, resolve, clear, or compensate call", async () => {
    const { controller } = await load(new FakeSessionStore(), { submits: 0 });
    const target = controller as unknown as Record<string, unknown>;
    for (const name of ["resend", "resolve", "clear", "compensate", "retryUnknown", "forget", "reset"]) {
      expect(target[name], name).toBeUndefined();
    }
  });

  it("stores no actor label or context key", async () => {
    const store = new FakeSessionStore();
    const { controller } = await load(store, { submits: 0 }, "clean");
    await controller.run(FIRST);
    const text = store.getItem("kix-session-journal") as string;
    expect(text).not.toContain(JOURNEY_IDENTITY_DESK_ACTOR);
    expect(text).not.toContain("|");
  });
});

describe("counter refusals before synthetic dispatch", () => {
  for (const { name, raw } of invalidCounterFixtures()) {
    it(`fences ${name} on open and before dispatch`, async () => {
      for (const injected of [false, true]) {
        const store = new FakeSessionStore();
        const spy = { submits: 0 };
        if (!injected) store.data.set("kix-session-journal", raw);
        const page = await load(store, spy, "clean");
        if (injected) store.data.set("kix-session-journal", raw);
        for (const target of [FIRST, SECOND]) {
          expect(await page.controller.run(target)).toMatchObject({ kind: "FENCED", fence: { reason: "evidence-lost", cause: "CORRUPT" } });
        }
        expect(spy.submits).toBe(0);
        expect(page.stub.effects().attaches).toBe(0);
        const again = await load(store, spy, "clean");
        expect(await again.controller.run(FIRST)).toMatchObject({ kind: "FENCED" });
        expect(spy.submits).toBe(0);
      }
    });
  }

  it.each(["loads", "nextSeq"] as const)("refuses exhausted %s without writes or attaches and retains UNKNOWN on reload and rebind", async (counter) => {
    const store = new FakeSessionStore();
    const unresolved = { ...journalRecord, scope: "sub-0001" };
    store.data.set("kix-session-journal", journalBlob({ loads: 1, nextSeq: 2, [counter]: M }, [unresolved]));
    const spy = { submits: 0 };
    for (let i = 0; i < 3; i += 1) {
      const page = await load(store, spy, "clean");
      const before = store.data.get("kix-session-journal");
      const sets = store.sets;
      page.controller.rebind(identitySender(page.identity, { bound: true }), "changed-context");
      expect(page.controller.resume()).toBe(0);
      expect(await page.controller.run(FIRST)).toMatchObject(counter === "loads"
        ? { kind: "FENCED", fence: { reason: "unavailable", cause: "COUNTER_EXHAUSTED" } }
        : { kind: "FENCED", fence: { reason: "unresolved", scope: unresolved.scope } });
      expect(await page.controller.run(SECOND)).toMatchObject(counter === "loads" ? { kind: "FENCED" } : { kind: "NOT_SENT", reason: "counter-exhausted" });
      expect(store.data.get("kix-session-journal")).toBe(before);
      expect(store.sets).toBe(sets);
      expect(page.journal.records()).toEqual([unresolved]);
      expect(spy.submits).toBe(0);
      expect(page.stub.effects().attaches).toBe(0);
    }
  });

  it("settles the last allocated intent and retains its reference across reload", async () => {
    const store = new FakeSessionStore();
    store.data.set("kix-session-journal", journalBlob({ nextSeq: M - 1 }));
    const spy = { submits: 0 };
    const page = await load(store, spy, "clean");
    expect(await page.controller.run(FIRST)).toMatchObject({ kind: "CONFIRMED", record: { seq: M - 1, intentRef: `intent-${M - 1}` } });
    await page.identity.refresh();
    const before = store.data.get("kix-session-journal");
    const sets = store.sets;
    expect(await page.controller.run(SECOND)).toMatchObject({ kind: "NOT_SENT", reason: "counter-exhausted" });
    expect(store.sets).toBe(sets);
    expect(store.data.get("kix-session-journal")).toBe(before);
    expect(page.journal.load()).toBe(2);
    expect(page.journal.nextSeq()).toBe(M);
    const reopened = await load(store, spy, "clean");
    expect(reopened.journal.records()).toEqual(page.journal.records());
    expect(await reopened.controller.run(FIRST)).toMatchObject({ kind: "NOT_SENT", reason: "counter-exhausted" });
    expect(spy.submits).toBe(1);
    expect(reopened.stub.effects().attaches).toBe(0);
  });

  it("keeps a late answer as an observation when digest-valid numeric damage appears during send", async () => {
    const store = new FakeSessionStore();
    const spy = { submits: 0 };
    const page = await load(store, spy, "held-response");
    const pending = page.controller.run(FIRST);
    await Promise.resolve();
    store.data.set("kix-session-journal", journalBlob({ loads: M + 1 }));
    page.stub.deliverHeld();
    expect(await pending).toMatchObject({ kind: "UNKNOWN", observed: "confirmed" });
    expect(page.controller.state().status).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
    expect(await page.controller.run(SECOND)).toMatchObject({ kind: "FENCED" });
    expect(spy.submits).toBe(1);
    expect((await load(store, spy)).controller.state().status).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
  });
});

describe("ambiguous evidence at dispatch and settlement", () => {
  const fenced = { kind: "FENCED", fence: { reason: "evidence-lost", cause: "CORRUPT" } };

  it.each(["before open", "before run", "after begin"])("blocks both scopes when injected %s", async timing => {
    const store = new FakeSessionStore();
    const spy = { submits: 0 };
    const answer = journalBlob({ nextSeq: 2 }, [{ ...journalRecord, outcome: "CONFIRMED", code: null }]);
    const inject = () => store.data.set(SESSION_JOURNAL_KEY, duplicateMember(answer, "outcome", "UNKNOWN", "out\\u0063ome"));
    if (timing === "before open") inject();
    const { controller, stub } = await load(store, spy, "clean");
    if (timing === "before run") inject();
    if (timing === "after begin") {
      const unsubscribe = controller.subscribe(() => {
        unsubscribe();
        const raw = store.getItem(SESSION_JOURNAL_KEY)!;
        store.data.set(SESSION_JOURNAL_KEY, duplicateMember(raw, "outcome", "UNKNOWN"));
      });
    }
    expect(await controller.run(FIRST)).toMatchObject(fenced);
    expect(await controller.run(SECOND)).toMatchObject(fenced);
    expect(controller.state().records).toEqual([]);
    expect(stub.effects().attaches).toBe(0);
    const reopened = await load(store, spy, "clean");
    expect(reopened.controller.resume()).toBe(0);
    expect(await reopened.controller.run(FIRST)).toMatchObject(fenced);
    expect(reopened.controller.state().records).toEqual([]);
    expect(spy.submits).toBe(0);
  });

  it.each(["verify", "settle"])("keeps a late confirmation observation-only after evidence loss at %s", async phase => {
    const store = new FakeSessionStore();
    const spy = { submits: 0 };
    const { controller, journal, stub } = await load(store, spy, "held-response");
    const pending = controller.run(FIRST);
    await Promise.resolve();
    const answer = journalBlob({ nextSeq: 2 }, [{ ...journal.records()[0], outcome: "CONFIRMED" }]);
    store.data.set(SESSION_JOURNAL_KEY, duplicateMember(answer, "outcome", "IN_FLIGHT"));
    if (phase === "verify") expect(controller.verify().kind).toBe("evidence-lost");
    stub.deliverHeld();
    expect(await pending).toMatchObject({ kind: "UNKNOWN", observed: "confirmed" });
    expect(controller.state().observations).toHaveLength(1);
    expect(journal.records()).toEqual([]);
    expect(await controller.run(FIRST)).toMatchObject(fenced);
    const reopened = await load(store, spy, "clean");
    expect(reopened.controller.resume()).toBe(0);
    expect(await reopened.controller.run(SECOND)).toMatchObject(fenced);
    expect(reopened.controller.state().records).toEqual([]);
    expect(spy.submits).toBe(1);
  });
});
