import { describe, expect, it } from "vitest";
import {
  NOTIFY_BUYER_ACTOR,
  NOTIFY_FOREIGN,
  NOTIFY_FOREIGN_ACTOR,
  NOTIFY_NOT_BOUND_REASON,
  NOTIFY_SETTLER_ACTOR,
  NotificationInboxController,
  StubNotificationInbox,
  createNotBoundNotificationInbox,
  createStubNotificationInbox,
  type NotificationInboxPort,
  type NotifyActRecord,
  type NotifyReceipt,
  type NotifyScenario,
} from "../src/index.js";

function controller(options: { scenario?: NotifyScenario; actorRef?: string } = {}): {
  port: StubNotificationInbox;
  client: NotificationInboxController;
} {
  const port = createStubNotificationInbox({ scenario: options.scenario ?? "clean" });
  return { port, client: new NotificationInboxController(port, options.actorRef ? { actorRef: options.actorRef } : {}) };
}

/**
 * Wraps a stub port so a chosen call's answer is held until `release` runs.
 * Only the first call of that kind is held; later calls go straight through.
 */
function holdCall(
  port: StubNotificationInbox,
  which: "read" | "readInquiry" | "act" | "all-reads",
): { held: NotificationInboxPort; release: () => void; releases: Array<() => void> } {
  let release: (() => void) | null = null;
  const releases: Array<() => void> = [];
  let calls = 0;
  const defer = <T>(run: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve) => {
      const go = () => void run().then(resolve);
      if (which === "all-reads") {
        releases.push(go);
      } else {
        release = go;
      }
    });
  const held: NotificationInboxPort = {
    environment: port.environment,
    source: port.source,
    scenario: port.scenario,
    read(request) {
      calls += 1;
      if (which === "read" && calls > 1) {
        return port.read(request);
      }
      if (which === "read" || which === "all-reads") {
        return defer(() => port.read(request));
      }
      return port.read(request);
    },
    readInquiry(request) {
      if (which === "readInquiry") {
        return defer(() => port.readInquiry(request));
      }
      return port.readInquiry(request);
    },
    act(request) {
      if (which === "act") {
        return defer(() => port.act(request));
      }
      return port.act(request);
    },
    synthetic(control, ref) {
      return port.synthetic(control, ref);
    },
  };
  return {
    held,
    release: () => release?.(),
    releases,
  };
}

async function ready(client: NotificationInboxController): Promise<void> {
  const result = await client.read();
  expect(result).toEqual({ kind: "APPLIED", readState: "ready" });
}

describe("notification inbox controller reads", () => {
  it("reduces a ready read to rows, assessment, and current freshness", async () => {
    const { client } = controller();
    await ready(client);
    const state = client.state();
    expect(state.readState).toBe("ready");
    expect(state.freshness).toBe("CURRENT");
    expect(state.snapshot?.notifications.length).toBe(4);
    expect(state.snapshot?.unreadCount).toBe(3);
    expect(state.assessment?.resolvable.length).toBe(3);
    expect(state.behind).toBe(false);
    expect(state.counters.reads).toBe(1);
  });

  it("reduces empty, stale, denied, refused, invalid, tuple-changed, and not-bound reads", async () => {
    const empty = controller({ scenario: "empty" });
    expect((await empty.client.read()).kind).toBe("APPLIED");
    expect(empty.client.state().readState).toBe("empty");
    expect(empty.client.state().snapshot).toBeNull();

    const stale = controller({ scenario: "stale" });
    await stale.client.read();
    expect(stale.client.state().readState).toBe("stale");
    expect(stale.client.state().freshness).toBe("STALE");

    const denied = controller({ scenario: "denied" });
    await denied.client.read();
    expect(denied.client.state().readState).toBe("denied");
    expect(denied.client.state().readCode).toBe("GRANT_REVOKED");

    const mixed = controller({ scenario: "tenant-mix" });
    await mixed.client.read();
    expect(mixed.client.state().readState).toBe("refused");
    expect(mixed.client.state().readCode).toBe("SCOPE_LEAK");

    const notBound = new NotificationInboxController(createNotBoundNotificationInbox());
    await notBound.read();
    expect(notBound.state().readState).toBe("not-bound");
    expect(notBound.state().readDetail).toBe(NOTIFY_NOT_BOUND_REASON);
    expect(notBound.state().freshness).toBe("UNAVAILABLE");
  });

  it("a read that never answers leaves the inbox unavailable, not empty", async () => {
    const { client } = controller({ scenario: "read-lost" });
    const result = await client.read();
    expect(result).toEqual({ kind: "APPLIED", readState: "unavailable" });
    expect(client.state().readState).toBe("unavailable");
    expect(client.state().freshness).toBe("UNAVAILABLE");
    expect(client.state().snapshot).toBeNull();
    // The failure is shown, and this class does not ask again on its own.
    expect(client.state().counters.reads).toBe(1);
  });

  it("drops a read answer that arrives after the context changed", async () => {
    // The port holds the answer until the context has moved.
    const port = createStubNotificationInbox();
    const { held, release } = holdCall(port, "read");
    const client = new NotificationInboxController(held);
    const pending = client.read();
    const context = client.switchActor(NOTIFY_SETTLER_ACTOR);
    expect(context).not.toBeNull();
    release();
    const result = await pending;
    expect(result).toEqual({ kind: "DROPPED", cause: "context-changed" });
    expect(client.state().snapshot).toBeNull();
    expect(client.state().counters.droppedReads).toBe(1);
    // The new context reads only its own subject's rows.
    await client.read();
    const snapshot = client.state().snapshot;
    expect(snapshot?.actorRef).toBe(NOTIFY_SETTLER_ACTOR);
    expect(snapshot?.notifications.every((row) => row.subjectRef === NOTIFY_SETTLER_ACTOR)).toBe(true);
  });

  it("drops an older read answer that arrives after a newer one", async () => {
    const port = createStubNotificationInbox();
    const { held, releases } = holdCall(port, "all-reads");
    const client = new NotificationInboxController(held);
    const first = client.read();
    const second = client.read();
    // Resolve the newer one first, then the older one.
    releases[1]?.();
    await second;
    releases[0]?.();
    const result = await first;
    expect(result).toEqual({ kind: "DROPPED", cause: "older-read" });
    expect(client.state().counters.droppedReads).toBe(1);
    expect(client.state().readState).toBe("ready");
  });

  it("a context switch clears rows, inquiry material, and the freshness of the old session", async () => {
    const { client } = controller();
    await ready(client);
    await client.loadInquiry("nqy-0001");
    expect(client.state().inquiry.phase).toBe("loaded");
    const next = client.switchRole("settler");
    expect(next).not.toBeNull();
    expect(next?.scope.role).toBe("settler");
    expect(next?.incarnation).toBe(2);
    const state = client.state();
    expect(state.snapshot).toBeNull();
    expect(state.readState).toBe("none");
    expect(state.inquiry.phase).toBe("none");
    expect(state.freshness).toBe("UNAVAILABLE");
    // The same person's second role is a second context.
    await client.read();
    expect(client.state().snapshot?.actorRef).toBe(NOTIFY_BUYER_ACTOR);
    // The buyer actor holds a grant; its settler-scope read lists the same
    // subject's rows but under the settler capability set, including sensitive
    // detail the buyer role withholds.
    expect(client.state().snapshot?.scope.role).toBe("settler");
    const sensitive = client.state().snapshot?.notifications.find((row) => row.sensitive);
    expect(sensitive?.detailState).toBe("shown");
  });
});

describe("notification inbox controller requests", () => {
  it("marks a notification read and records the receipt without claiming an effect", async () => {
    const { client } = controller();
    await ready(client);
    const result = await client.markRead("ntf-0001");
    expect(result.kind).toBe("APPLIED");
    if (result.kind !== "APPLIED") {
      return;
    }
    expect(result.record.phase).toBe("applied");
    expect(result.record.receipt?.kind).toBe("read-marked");
    expect(result.record.receipt?.confirmsEconomicEffect).toBe(false);
    expect(client.state().behind).toBe(true);
    expect(client.state().last?.receipt?.notificationRef).toBe("ntf-0001");
  });

  it("resolves an offered action to a destination, not a send", async () => {
    const { client } = controller();
    await ready(client);
    const result = await client.resolveAction("ntf-0001");
    expect(result.kind).toBe("APPLIED");
    if (result.kind !== "APPLIED") {
      return;
    }
    expect(result.record.receipt?.destination).toEqual({ kind: "authority", ref: "trd-0001" });
    expect(result.record.receipt?.externalSendWired).toBe(false);
  });

  it("blocks a stale-issued notification's action before the port, and the port would reject it anyway", async () => {
    const { client, port } = controller({ scenario: "late" });
    await ready(client);
    const result = await client.resolveAction("ntf-0050");
    expect(result.kind).toBe("NOT_SENT");
    if (result.kind !== "NOT_SENT") {
      return;
    }
    expect(result.reason).toBe("blocked");
    expect(result.detail).toContain("older grant generation");
    // Nothing reached the source for it.
    expect(port.effects().acts).toBe(0);
  });

  it("rejects a request whose notification the last read does not list", async () => {
    const { client, port } = controller();
    await ready(client);
    const result = await client.markRead("ntf-0011");
    expect(result.kind).toBe("NOT_SENT");
    if (result.kind === "NOT_SENT") {
      expect(result.reason).toBe("unknown-ref");
    }
    expect(port.effects().acts).toBe(0);
    const alreadyRead = await client.markRead("ntf-0003");
    expect(alreadyRead.kind).toBe("NOT_SENT");
    if (alreadyRead.kind === "NOT_SENT") {
      expect(alreadyRead.reason).toBe("unknown-ref");
    }
  });

  it("a request built under a grant generation the source has moved past comes back rejected", async () => {
    const { client, port } = controller();
    await ready(client);
    // The grant rotates at the source after the read the page holds.
    expect(port.synthetic("rotate-grant", "ngr-0001")).toBe(true);
    const result = await client.markRead("ntf-0001");
    expect(result.kind).toBe("REJECTED");
    if (result.kind === "REJECTED") {
      expect(result.record.code).toBe("GENERATION_STALE");
    }
    // A rejection is a real answer, but the view is behind until a fresh read.
    expect(client.state().behind).toBe(true);
    expect(client.state().fence).toBeNull();
    // The read still carries this session's grant floor, so it comes back
    // generation-stale rather than mixing the two generations on one screen.
    const stale = await client.read();
    expect(stale).toEqual({ kind: "APPLIED", readState: "generation-stale" });
    expect(client.state().snapshot).toBeNull();
    // A new context drops the floor; the next read reports the current grant.
    const next = client.switchActor(NOTIFY_BUYER_ACTOR);
    expect(next).not.toBeNull();
    await client.read();
    expect(client.state().readState).toBe("ready");
    expect(client.state().behind).toBe(false);
    expect(client.state().snapshot?.grantGeneration).toBe(2);
    // Rows issued under the older grant are stale-issue in the new session.
    expect(client.state().snapshot?.notifications.every((row) => row.issueState === "stale-issue")).toBe(true);
  });

  it("a lost request outcome is unknown, not retried, and fences later requests", async () => {
    const { client } = controller({ scenario: "act-lost" });
    await ready(client);
    const result = await client.markRead("ntf-0001");
    expect(result.kind).toBe("UNKNOWN");
    const state = client.state();
    expect(state.last?.phase).toBe("unknown");
    expect(state.fence?.reason).toBe("unknown-outcome");
    // Every later request is fenced, and a read does not lift the fence.
    const again = await client.markRead("ntf-0002");
    expect(again.kind).toBe("FENCED");
    await client.read();
    expect(client.state().fence?.reason).toBe("unknown-outcome");
    const still = await client.resolveAction("ntf-0004");
    expect(still.kind).toBe("FENCED");
    // Another subject has its own inbox. The original subject stays fenced on return.
    const next = client.switchActor(NOTIFY_SETTLER_ACTOR);
    expect(next).not.toBeNull();
    expect(client.state().earlierUnknown).toBe(1);
    expect(client.state().fence).toBeNull();
  });

  it("a refused request answer is untrusted and fences later requests the same way", async () => {
    const { client } = controller({ scenario: "resolve-claims" });
    await ready(client);
    const result = await client.resolveAction("ntf-0001");
    expect(result.kind).toBe("UNKNOWN");
    if (result.kind === "UNKNOWN") {
      expect(result.record.phase).toBe("refused");
      expect(result.record.code).toBe("CLAIM");
    }
    expect(client.state().fence?.reason).toBe("unknown-outcome");
    client.switchRole("buyer");
    await client.read();
    expect((await client.resolveAction("ntf-0001")).kind).toBe("FENCED");
    expect(client.state().counters.acts).toBe(1);
  });

  it("one request at a time: a second request while one is in flight never leaves", async () => {
    const port = createStubNotificationInbox();
    const { held, release } = holdCall(port, "act");
    const client = new NotificationInboxController(held);
    await client.read();
    const pending = client.markRead("ntf-0001");
    const second = await client.markRead("ntf-0002");
    expect(second.kind).toBe("FENCED");
    if (second.kind === "FENCED") {
      expect(second.fence.reason).toBe("in-flight");
    }
    release();
    const result = await pending;
    expect(result.kind).toBe("APPLIED");
    expect(port.effects().acts).toBe(1);
  });

  it("no request leaves before a ready read, and none leaves a not-bound port", async () => {
    const { client, port } = controller();
    const early = await client.markRead("ntf-0001");
    expect(early.kind).toBe("NOT_SENT");
    if (early.kind === "NOT_SENT") {
      expect(early.reason).toBe("no-snapshot");
    }
    expect(port.effects().acts).toBe(0);

    const notBound = new NotificationInboxController(createNotBoundNotificationInbox());
    await notBound.read();
    const result = await notBound.markRead("ntf-0001");
    expect(result.kind).toBe("NOT_SENT");
    if (result.kind === "NOT_SENT") {
      expect(result.reason).toBe("not-bound");
      expect(result.detail).toBe(NOTIFY_NOT_BOUND_REASON);
    }
  });
});

describe("notification inbox controller inquiries", () => {
  it("loads support material for a resolvable open-support notification", async () => {
    const { client } = controller();
    await ready(client);
    const result = await client.loadInquiry("nqy-0001");
    expect(result).toEqual({ kind: "APPLIED", phase: "loaded" });
    const state = client.state();
    expect(state.inquiry.value?.inquiryRef).toBe("nqy-0001");
    expect(state.inquiry.value?.declaration.realPersonalData).toBe(false);
    expect(state.inquiry.value?.declaration.authorityRecord).toBe(false);
  });

  it("refuses to send an inquiry before a read, or under a not-bound port", async () => {
    const { client, port } = controller();
    const early = await client.loadInquiry("nqy-0001");
    expect(early.kind).toBe("NOT_SENT");
    if (early.kind === "NOT_SENT") {
      expect(early.reason).toBe("no-snapshot");
    }
    expect(port.effects().inquiries).toBe(0);

    const notBound = new NotificationInboxController(createNotBoundNotificationInbox());
    await notBound.read();
    const result = await notBound.loadInquiry("nqy-0001");
    expect(result.kind).toBe("NOT_SENT");
    if (result.kind === "NOT_SENT") {
      expect(result.reason).toBe("not-bound");
    }
    expect(notBound.state().inquiry.phase).toBe("not-bound");
  });

  it("a denied or refused inquiry leaves no material on screen", async () => {
    const denied = controller({ scenario: "inquiry-denied" });
    await denied.client.read();
    const result = await denied.client.loadInquiry("nqy-0001");
    expect(result).toEqual({ kind: "APPLIED", phase: "denied" });
    expect(denied.client.state().inquiry.code).toBe("INQUIRY_DENIED");
    expect(denied.client.state().inquiry.value).toBeNull();

    const leaked = controller({ scenario: "inquiry-leak" });
    await leaked.client.read();
    const refused = await leaked.client.loadInquiry("nqy-0001");
    expect(refused).toEqual({ kind: "APPLIED", phase: "refused" });
    expect(leaked.client.state().inquiry.value).toBeNull();
  });

  it("drops an inquiry answer that arrives after the context changed", async () => {
    const port = createStubNotificationInbox();
    const { held, release } = holdCall(port, "readInquiry");
    const client = new NotificationInboxController(held);
    await client.read();
    const pending = client.loadInquiry("nqy-0001");
    client.switchRole("settler");
    release();
    const result = await pending;
    expect(result).toEqual({ kind: "DROPPED", cause: "context-changed" });
    expect(client.state().inquiry.value).toBeNull();
    expect(client.state().counters.droppedInquiries).toBe(1);
  });

  it("a non-ready read clears the inquiry material of the earlier view", async () => {
    const { client, port } = controller();
    await ready(client);
    await client.loadInquiry("nqy-0001");
    expect(client.state().inquiry.phase).toBe("loaded");
    // The grant is revoked at the source; the next read is denied and the
    // material of the earlier view leaves with it.
    expect(port.synthetic("revoke-grant", "ngr-0001")).toBe(true);
    await client.read();
    expect(client.state().readState).toBe("denied");
    expect(client.state().inquiry.phase).toBe("none");
    expect(client.state().inquiry.value).toBeNull();
    expect(client.state().snapshot).toBeNull();
  });
});

describe("controller context switching", () => {
  it("a tenant switch refuses while a request is in flight", async () => {
    const port = createStubNotificationInbox();
    const { held, release } = holdCall(port, "act");
    const client = new NotificationInboxController(held);
    await client.read();
    const pending = client.markRead("ntf-0001");
    expect(client.switchTenant(NOTIFY_FOREIGN)).toBeNull();
    release();
    await pending;
    const next = client.switchTenant(NOTIFY_FOREIGN);
    expect(next).not.toBeNull();
    expect(next?.scope.tenantId).toBe(NOTIFY_FOREIGN);
  });

  it("the foreign actor's own context reads the foreign tenant, and the buyer is denied there", async () => {
    const port = createStubNotificationInbox();
    const foreign = new NotificationInboxController(port, { actorRef: NOTIFY_FOREIGN_ACTOR, tenantId: NOTIFY_FOREIGN });
    await foreign.read();
    expect(foreign.state().readState).toBe("ready");
    expect(foreign.state().snapshot?.scope.tenantId).toBe(NOTIFY_FOREIGN);

    const buyer = new NotificationInboxController(port, { actorRef: NOTIFY_BUYER_ACTOR, tenantId: NOTIFY_FOREIGN });
    await buyer.read();
    expect(buyer.state().readState).toBe("denied");
    expect(buyer.state().readCode).toBe("GRANT_DENIED");
  });
});

// Audit 10: navigation changes view identity, never unresolved resource identity.
it("retains exact unresolved identity through same-scope and A→B→A navigation", async () => {
  const { client } = controller({ scenario: "act-lost" });
  await client.read();
  const original = client.state().context;
  expect((await client.markRead("ntf-0001")).kind).toBe("UNKNOWN");
  const record = client.state().last;
  client.switchRole("buyer");
  expect(client.state().snapshot).toBeNull();
  await client.read();
  expect((await client.markRead("ntf-0001")).kind).toBe("FENCED");
  client.switchActor(NOTIFY_SETTLER_ACTOR);
  expect(client.state().fence).toBeNull();
  client.switchActor(NOTIFY_BUYER_ACTOR);
  client.switchRole("buyer");
  await client.read();
  expect(client.state().context.key).not.toBe(original.key);
  expect(client.state().last).toEqual(record);
  expect(client.state().earlierUnknown).toBe(1);
  expect(client.canSend("mark-read").allowed).toBe(false);
  expect((await client.markRead("ntf-0001")).kind).toBe("FENCED");
  expect(client.state().counters.acts).toBe(1);
});

it("published capabilities, nested rows and assessments cannot change controller eligibility", async () => {
  const { client } = controller({ scenario: "clean" });
  await client.read();
  const before = client.state();
  const published = client.state();
  published.snapshot!.capabilities = [];
  (published.snapshot!.notifications as unknown[]).length = 0;
  if (published.assessment) (published.assessment.markable as unknown[]).length = 0;
  expect(client.state()).toEqual(before);
  expect(client.canSend("mark-read").allowed).toBe(true);
});

it("detaches injected port snapshots before publishing capabilities and inquiry material", async () => {
  const source = createStubNotificationInbox();
  const captured = await source.read({ contextKey: "source", actorRef: NOTIFY_BUYER_ACTOR, scope: { tenantId: "ten-0001", role: "buyer" }, focusRef: null, grantFloor: null, watermarkFloor: null });
  if (captured.kind !== "ready") throw Error("Expected fixture read");
  source.read = async () => captured;
  const client = new NotificationInboxController(source);
  await client.read();
  await client.loadInquiry("nqy-0001");
  const before = client.state();
  const published = client.state();
  if (published.inquiry.value) {
    published.inquiry.value.lines[0]!.text = "tampered material";
    published.inquiry.value.declaration.authorityRecord = true as unknown as false;
  }
  captured.snapshot.capabilities = [];
  captured.snapshot.notifications = [];
  expect(client.state()).toEqual(before);
  expect(client.canSend("mark-read").allowed).toBe(true);
});

it("roles on the same inbox subject cannot bypass or expose an unresolved request", async () => {
  const { client } = controller({ scenario: "act-lost" });
  await client.read();
  await client.markRead("ntf-0001");
  const original = client.state().last;
  client.switchRole("organizer");
  expect(client.state().last).toBeNull();
  await client.read();
  expect((await client.markRead("ntf-0001")).kind).toBe("FENCED");
  client.switchRole("buyer");
  await client.read();
  expect(client.state().last).toEqual(original);
  expect(client.state().counters.acts).toBe(1);
  expect(client.state().earlierUnknown).toBe(1);
});

function corruptReceipt(receipt: NotifyReceipt): void {
  if (receipt.destination?.kind === "authority") receipt.destination.ref = "trd-9999";
  if (receipt.destination?.kind === "support") receipt.destination.inquiryRef = "nqy-9999";
  Object.assign(receipt, {
    kind: receipt.kind === "resolved" ? "read-marked" : "resolved",
    notificationRef: "ntf-9999",
    checkedGeneration: 99,
    confirmsEconomicEffect: true,
    externalSendWired: true,
  });
}

function corruptRecord(record: NotifyActRecord): void {
  record.action.kind = record.action.kind === "resolve" ? "mark-read" : "resolve";
  record.action.notificationRef = "ntf-9999";
  record.seq = 99;
  record.phase = record.phase === "applied" ? "unknown" : "applied";
  record.code = "FORGED";
  record.detail = "forged";
  if (record.receipt) corruptReceipt(record.receipt);
}

describe("notification action evidence ownership", () => {
  it.each([
    ["mark-read", "ntf-0001", null],
    ["resolve", "ntf-0001", { kind: "authority", ref: "trd-0001" }],
    ["resolve", "ntf-0002", { kind: "support", inquiryRef: "nqy-0001" }],
  ] as const)("isolates %s on %s from port, result and state mutations", async (kind, notificationRef, destination) => {
    const { client, port } = controller();
    const act = port.act.bind(port);
    const receipts: NotifyReceipt[] = [];
    const generations: number[] = [];
    port.act = async (request) => {
      generations.push(request.scope.grantGeneration);
      const outcome = await act(request);
      if (outcome.kind === "applied") receipts.push(outcome.receipt);
      return outcome;
    };
    await ready(client);
    const result = await (kind === "resolve" ? client.resolveAction(notificationRef) : client.markRead(notificationRef));
    if (result.kind !== "APPLIED" || !receipts[0]) throw new Error("Expected a completed action");
    const baseline = client.state();
    expect(baseline.last).toEqual({
      seq: 1, action: { kind, notificationRef }, phase: "applied", code: null, detail: null,
      receipt: {
        kind: destination ? "resolved" : "read-marked", notificationRef, destination,
        checkedGeneration: 1, confirmsEconomicEffect: false, externalSendWired: false,
      },
    });
    corruptReceipt(receipts[0]);
    expect(result.record).toEqual(baseline.last);
    expect(client.state()).toEqual(baseline);
    const portEvidence = structuredClone(receipts[0]);
    corruptRecord(result.record);
    expect(receipts[0]).toEqual(portEvidence);
    expect(client.state()).toEqual(baseline);
    const published = client.state().last;
    if (!published) throw new Error("Missing published action");
    corruptRecord(published);
    expect(client.state()).toEqual(baseline);
    expect(await client.resolveAction("ntf-0001")).toMatchObject({ kind: "NOT_SENT", reason: "stale-read" });
    await ready(client);
    expect((await client.resolveAction("ntf-0001")).kind).toBe("APPLIED");
    expect(generations).toEqual([1, 1]);
  });

  it("keeps the source rejection after the caller edits the record", async () => {
    const { client, port } = controller();
    await ready(client);
    port.synthetic("rotate-grant", "ngr-0001");
    const result = await client.markRead("ntf-0001");
    if (result.kind !== "REJECTED") throw new Error("Expected stale generation rejection");
    const baseline = client.state();
    expect(baseline.last).toMatchObject({
      phase: "rejected", code: "GENERATION_STALE", receipt: null,
      action: { kind: "mark-read", notificationRef: "ntf-0001" },
    });
    corruptRecord(result.record);
    expect(client.state()).toEqual(baseline);
    expect(port.effects().acts).toBe(1);
  });

  it.each([
    ["response loss", "act-lost", "unknown"],
    ["a refused resolve", "resolve-claims", "refused"],
    ["an uncloneable reply", "clean", "unknown"],
  ] as const)("protects unresolved evidence after %s", async (_cause, scenario, phase) => {
    const { client, port } = controller({ scenario });
    if (scenario === "clean") {
      const act = port.act.bind(port);
      port.act = async (request) => Object.assign(await act(request), { uncloneable: () => 0 });
    }
    await ready(client);
    const result = await client.resolveAction("ntf-0001");
    if (result.kind !== "UNKNOWN") throw new Error("Expected an unresolved action");
    const baseline = client.state();
    const fence = { reason: "unknown-outcome", action: "resolve", seq: 1 };
    expect(baseline.fence).toEqual(fence);
    expect(baseline.last).toMatchObject({ phase, receipt: null, action: { kind: "resolve", notificationRef: "ntf-0001" } });
    corruptRecord(result.record);
    expect(client.state()).toEqual(baseline);
    const published = client.state();
    if (!published.fence || !published.last) throw new Error("Missing unresolved evidence");
    published.fence.action = "mark-read";
    corruptRecord(published.last);
    const blocked = await client.markRead("ntf-0002");
    if (blocked.kind !== "FENCED" || blocked.fence.reason !== "unknown-outcome") throw new Error("Missing fence");
    blocked.fence.seq = 99;
    blocked.fence.action = "mark-read";
    await ready(client);
    expect(client.state()).toMatchObject({ fence, last: baseline.last, earlierUnknown: 0 });
    client.switchRole("buyer");
    expect(client.state()).toMatchObject({ fence, last: baseline.last, earlierUnknown: 1 });
    client.switchRole("organizer");
    expect(client.state()).toMatchObject({ fence, last: null, earlierUnknown: 1 });
    expect(await client.resolveAction("ntf-0001")).toEqual({ kind: "FENCED", fence });
    client.switchRole("buyer");
    client.switchTenant(NOTIFY_FOREIGN);
    expect(client.state()).toMatchObject({ fence: null, last: null, earlierUnknown: 1 });
    client.switchTenant(baseline.context.scope.tenantId);
    await ready(client);
    expect(client.state()).toMatchObject({ fence, last: baseline.last, earlierUnknown: 1 });
    expect(await client.markRead("ntf-0002")).toEqual({ kind: "FENCED", fence });
    expect(port.effects().acts).toBe(1);
  });
});
