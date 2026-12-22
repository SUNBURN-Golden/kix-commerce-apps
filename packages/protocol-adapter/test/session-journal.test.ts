import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SESSION_JOURNAL_BUDGET,
  SESSION_JOURNAL_KEY,
  SESSION_JOURNAL_QUARANTINE_KEY,
  openSessionJournal,
  peekSessionJournal,
} from "../src/index.js";
import { sha256Hex } from "../src/sha256.js";
import { FakeSessionStore } from "./support/fake-session-store.js";

import { duplicateMember, invalidCounterFixtures, journalBlob as blob, journalRecord, MAX_COUNTER as M } from "./support/session-journal-fixtures.js";

const TAG = "0123456789abcdef";

function begin(journal: ReturnType<typeof openSessionJournal>, n: number, scope = `subject-${n}`) {
  return journal.begin({ intentRef: `intent-${n}`, scope, contextTag: TAG });
}

describe("session journal", () => {
  it("opens an empty journal and writes ahead of a send", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    expect(journal.status()).toEqual({ kind: "ready" });
    expect(journal.load()).toBe(1);
    expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(blob());
    expect(begin(journal, 1)).toMatchObject({ ok: true, record: { seq: 1, outcome: "IN_FLIGHT", loadNo: 1 } });
    expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(blob({ nextSeq: 2 }, [{ ...journalRecord, outcome: "IN_FLIGHT", code: null }]));
    // The record is in the store before anything is sent.
    expect(store.getItem(SESSION_JOURNAL_KEY)).toContain("intent-1");
    expect(journal.settle("intent-1", "CONFIRMED", null)).toMatchObject({ ok: true, record: { outcome: "CONFIRMED" } });
    expect(journal.records().map((r) => r.outcome)).toEqual(["CONFIRMED"]);
  });

  it("stores only tokens and a context hash, never free text or an actor label", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    expect(journal.begin({ intentRef: "intent 1", scope: "s", contextTag: TAG })).toEqual({ ok: false, reason: "FIELD_REFUSED" });
    expect(journal.begin({ intentRef: "intent-1", scope: "kim@example.com ", contextTag: TAG })).toEqual({ ok: false, reason: "FIELD_REFUSED" });
    expect(journal.begin({ intentRef: "intent-1", scope: "s", contextTag: "identity-desk" })).toEqual({ ok: false, reason: "FIELD_REFUSED" });
    expect(journal.begin({ intentRef: "x".repeat(65), scope: "s", contextTag: TAG })).toEqual({ ok: false, reason: "FIELD_REFUSED" });
    expect(journal.records()).toHaveLength(0);
    expect(store.getItem(SESSION_JOURNAL_KEY)).not.toContain("@");
  });

  it("recovers an unresolved intent as UNKNOWN on the next load and keeps a confirmed one as history", () => {
    const store = new FakeSessionStore();
    const first = openSessionJournal(store);
    begin(first, 1);
    first.settle("intent-1", "CONFIRMED", null);
    begin(first, 2);
    const second = openSessionJournal(store);
    expect(second.load()).toBe(2);
    expect(second.recoveredCount()).toBe(1);
    expect(second.records().map((r) => [r.intentRef, r.outcome, r.code, r.loadNo])).toEqual([
      ["intent-1", "CONFIRMED", null, 1],
      ["intent-2", "UNKNOWN", "RECOVERED_AFTER_RELOAD", 1],
    ]);
    expect(second.scopeBlock("subject-2")).toMatchObject({ reason: "unresolved", recovered: true, earlierLoad: true });
    expect(second.scopeBlock("subject-1")).toBeNull();
    // The next intent number continues; no number is issued twice.
    expect(second.nextSeq()).toBe(3);
  });

  it("keeps an UNKNOWN fence through a thousand load cycles", () => {
    const store = new FakeSessionStore();
    const first = openSessionJournal(store);
    begin(first, 1);
    let journal = first;
    for (let i = 0; i < 1000; i += 1) {
      journal = openSessionJournal(store);
    }
    expect(journal.load()).toBe(1001);
    expect(journal.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved" });
    expect(journal.records()).toHaveLength(1);
  });

  it("turns in-flight records UNKNOWN on a tab resume", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    expect(journal.recoverInFlight("TAB_RESUMED")).toBe(1);
    expect(journal.records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "TAB_RESUMED" });
    expect(openSessionJournal(store).records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "TAB_RESUMED" });
    // An answer for a record that is no longer in flight changes nothing.
    expect(journal.settle("intent-1", "CONFIRMED", null)).toEqual({ ok: false, reason: "NOT_IN_FLIGHT" });
    expect(journal.records()[0]?.outcome).toBe("UNKNOWN");
  });

  it("refuses a duplicate intent", () => {
    const journal = openSessionJournal(new FakeSessionStore());
    begin(journal, 1);
    expect(begin(journal, 1, "subject-9")).toEqual({ ok: false, reason: "DUPLICATE_INTENT" });
  });
});

describe("session journal damage", () => {
  const cases: [string, string, "CORRUPT" | "UNSUPPORTED_VERSION"][] = [
    ["not json", "{not json", "CORRUPT"],
    ["truncated", blob().slice(0, 30), "CORRUPT"],
    ["an array", "[]", "CORRUPT"],
    ["null", "null", "CORRUPT"],
    ["a string", '"x"', "CORRUPT"],
    ["wrong shape", JSON.stringify({ v: 1, records: "x" }), "CORRUPT"],
    ["digest mismatch", blob({ digest: "0".repeat(64) }), "CORRUPT"],
    ["extra key", blob({ extra: 1 }), "CORRUPT"],
    ["bad record", blob({}, [{ seq: 1 }]), "CORRUPT"],
    ["version 0", blob({ v: 0 }), "UNSUPPORTED_VERSION"],
    ["version 2", blob({ v: 2 }), "UNSUPPORTED_VERSION"],
    ["no version", JSON.stringify({ loads: 1 }), "UNSUPPORTED_VERSION"],
  ];

  for (const [name, text, cause] of cases) {
    it(`quarantines ${name} as ${cause} and holds every scope`, () => {
      const store = new FakeSessionStore();
      store.data.set(SESSION_JOURNAL_KEY, text);
      const journal = openSessionJournal(store);
      expect(journal.status()).toEqual({ kind: "evidence-lost", cause });
      expect(store.data.has(SESSION_JOURNAL_KEY)).toBe(false);
      expect(store.data.get(SESSION_JOURNAL_QUARANTINE_KEY)).toContain(cause);
      expect(journal.scopeBlock("any-scope")).toEqual({ reason: "evidence-lost", cause });
      expect(begin(journal, 1)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
      expect(journal.nextSeq()).toBe(0);
      // The loss survives a second load. A reload is not a way out.
      const again = openSessionJournal(store);
      expect(again.status()).toEqual({ kind: "evidence-lost", cause });
      expect(begin(again, 1)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
      expect(store.data.has(SESSION_JOURNAL_KEY)).toBe(false);
    });
  }

  it("leaves the original blob when the quarantine write fails, and stays lost", () => {
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_KEY, "{broken");
    store.throwOnSet = true;
    const journal = openSessionJournal(store);
    expect(journal.status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
    expect(store.data.get(SESSION_JOURNAL_KEY)).toBe("{broken");
    store.throwOnSet = false;
    expect(openSessionJournal(store).status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
  });

  it("treats a blob over the byte budget as corrupt", () => {
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_KEY, blob({}, []) + " ".repeat(SESSION_JOURNAL_BUDGET.maxBytes));
    expect(openSessionJournal(store).status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
  });

  it("detects a store cleared in the middle of the session", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    store.data.delete(SESSION_JOURNAL_KEY);
    expect(journal.verify()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
    expect(journal.scopeBlock("subject-1")).toMatchObject({ reason: "evidence-lost" });
    expect(journal.settle("intent-1", "CONFIRMED", null)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  });

  it("keeps a mid-session loss across reloads by recording it in the quarantine entry", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    store.data.delete(SESSION_JOURNAL_KEY);
    expect(journal.verify()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
    expect(JSON.parse(store.data.get(SESSION_JOURNAL_QUARANTINE_KEY) ?? "null")).toMatchObject({ cause: "LOST_DURING_SESSION", raw: "" });
    expect(store.data.has(SESSION_JOURNAL_KEY)).toBe(false);
    for (let load = 0; load < 5; load += 1) {
      const reopened = openSessionJournal(store);
      expect(reopened.status()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
      expect(begin(reopened, 1)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
      expect(reopened.nextSeq()).toBe(0);
      expect(store.data.has(SESSION_JOURNAL_KEY)).toBe(false);
    }
  });

  it("still holds a mid-session loss in memory when the quarantine write is refused", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    store.data.delete(SESSION_JOURNAL_KEY);
    store.throwOnSet = true;
    expect(journal.verify()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  });

  it("quarantines a blob damaged in the middle of the session", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    store.data.set(SESSION_JOURNAL_KEY, "garbage");
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
    expect(journal.status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
  });

  it("holds every write when there is no store or the store throws", () => {
    const none = openSessionJournal(null);
    expect(none.status()).toEqual({ kind: "unavailable", cause: "NO_STORE" });
    expect(begin(none, 1)).toEqual({ ok: false, reason: "UNAVAILABLE" });
    expect(none.scopeBlock("s")).toMatchObject({ reason: "unavailable" });
    const blocked = new FakeSessionStore();
    blocked.throwOnGet = true;
    expect(openSessionJournal(blocked).status()).toEqual({ kind: "unavailable", cause: "NO_STORE" });
    const full = new FakeSessionStore();
    full.throwOnSet = true;
    const journal = openSessionJournal(full);
    expect(journal.status()).toEqual({ kind: "unavailable", cause: "WRITE_REFUSED" });
    expect(begin(journal, 1)).toEqual({ ok: false, reason: "UNAVAILABLE" });
  });
});

describe("session journal writes", () => {
  it("refuses the intent before a send when the store is over quota, and changes nothing", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    const before = store.getItem(SESSION_JOURNAL_KEY);
    store.quota = 10;
    expect(begin(journal, 1)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
    expect(journal.records()).toHaveLength(0);
    expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(before);
    expect(journal.status()).toEqual({ kind: "ready" });
    store.quota = null;
    expect(begin(journal, 1)).toMatchObject({ ok: true });
  });

  it("refuses a partial write that throws, puts the earlier blob back, and records nothing", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    const before = store.getItem(SESSION_JOURNAL_KEY);
    store.partialThenThrow = 20;
    store.faultOnce = true;
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
    expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(before);
    expect(journal.records().map((r) => r.intentRef)).toEqual(["intent-1"]);
    expect(journal.status()).toEqual({ kind: "ready" });
    expect(openSessionJournal(store).records().map((r) => r.intentRef)).toEqual(["intent-1"]);
  });

  it("refuses a silent partial write by reading it back, and puts the earlier blob back", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    const before = store.getItem(SESSION_JOURNAL_KEY);
    store.silentTruncate = 40;
    store.faultOnce = true;
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
    expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(before);
    expect(journal.records().map((r) => r.intentRef)).toEqual(["intent-1"]);
  });

  it("locks the session when a partial write cannot be put back", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    store.silentTruncate = 40;
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
    // The restore was truncated too, so the store now holds damage. The next check quarantines it.
    expect(begin(journal, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
    expect(journal.status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
  });

  it("reads a truncated store on the next load as corrupt, never as a smaller journal", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    begin(journal, 2);
    const text = store.getItem(SESSION_JOURNAL_KEY) as string;
    store.data.set(SESSION_JOURNAL_KEY, text.slice(0, text.length - 25));
    expect(openSessionJournal(store).status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });
  });

  it("fails a settle write without losing the fence", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    begin(journal, 1);
    store.throwOnSet = true;
    expect(journal.settle("intent-1", "CONFIRMED", null)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
    expect(journal.markUnknown("intent-1", "JOURNAL_SETTLE_FAILED")).toBe(false);
    expect(journal.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved", record: { outcome: "UNKNOWN", code: "JOURNAL_SETTLE_FAILED" } });
    store.throwOnSet = false;
    // The store still holds the in-flight text. The next load turns it UNKNOWN.
    const next = openSessionJournal(store);
    expect(next.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved", recovered: true });
  });

  it("refuses the 33rd record and never evicts an UNKNOWN", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    for (let n = 1; n <= SESSION_JOURNAL_BUDGET.maxRecords; n += 1) {
      expect(begin(journal, n)).toMatchObject({ ok: true });
      journal.settle(`intent-${n}`, n === 1 ? "UNKNOWN" : "CONFIRMED", n === 1 ? "RESPONSE_LOST" : null);
    }
    expect(begin(journal, 33)).toEqual({ ok: false, reason: "JOURNAL_FULL" });
    expect(journal.records()).toHaveLength(SESSION_JOURNAL_BUDGET.maxRecords);
    expect(journal.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved" });
    expect(journal.budgetInfo().usedBytes).toBeLessThanOrEqual(SESSION_JOURNAL_BUDGET.maxBytes);
  });

  it("refuses an intent when the byte budget is the limit, leaving room to settle", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store, { budget: { maxRecords: 32, maxBytes: 900 } });
    let accepted = 0;
    for (let n = 1; n <= 10; n += 1) {
      const result = begin(journal, n);
      if (!result.ok) {
        expect(result.reason).toBe("JOURNAL_FULL");
        break;
      }
      accepted += 1;
    }
    expect(accepted).toBeGreaterThan(0);
    expect(accepted).toBeLessThan(10);
    // Every accepted intent still settles as UNKNOWN with the longest code, inside the budget.
    for (let n = 1; n <= accepted; n += 1) {
      expect(journal.settle(`intent-${n}`, "UNKNOWN", "X".repeat(32))).toMatchObject({ ok: true });
    }
    expect(journal.budgetInfo().usedBytes).toBeLessThanOrEqual(900);
    // Reopening within the same budget accepts what was written.
    expect(openSessionJournal(store, { budget: { maxRecords: 32, maxBytes: 900 } }).status()).toEqual({ kind: "ready" });
  });

  it("has no clear, remove, evict, or expiry call", () => {
    const journal = openSessionJournal(new FakeSessionStore()) as unknown as Record<string, unknown>;
    for (const name of ["clear", "remove", "evict", "expire", "reset", "delete", "resend", "resolve"]) {
      expect(journal[name], name).toBeUndefined();
    }
  });
});

describe("session journal source", () => {
  it("uses no other storage, clock, network, or random source", () => {
    const source = readFileSync(path.join(__dirname, "../src/session-journal.ts"), "utf8") + readFileSync(path.join(__dirname, "../src/session-recovery-controller.ts"), "utf8");
    for (const banned of ["localStorage", "document.cookie", "indexedDB", "fetch(", "Date", "Math.random(", "setTimeout", "retry", "fallback", "Number(", "parseInt", "BigInt", ".reduce(", "Idempotency", "capture", "placeHold", "commerce-bindings"]) {
      expect(source.includes(banned), banned).toBe(false);
    }
  });
});

describe("journal counter integrity", () => {
  const corrupt = { kind: "evidence-lost", cause: "CORRUPT" };
  for (const { name, raw } of invalidCounterFixtures()) {
    it(`rejects digest-valid ${name} on inspection, open, reopen, begin and settle`, () => {
      const env = JSON.parse(raw);
      // An independent canary: checksum damage cannot explain these numeric rejections.
      expect(env.digest).toBe(sha256Hex(JSON.stringify([env.v, env.loads, env.nextSeq, env.records])));
      if (name.endsWith("=-0")) expect(raw).toContain(":-0");
      const store = new FakeSessionStore();
      store.data.set(SESSION_JOURNAL_KEY, raw);
      expect(peekSessionJournal({ getItem: (key) => store.getItem(key) })).toEqual(corrupt);
      expect(store.sets).toBe(0);
      expect(store.data.get(SESSION_JOURNAL_KEY)).toBe(raw);
      const opened = openSessionJournal(store);
      expect(opened.status()).toEqual(corrupt);
      expect(openSessionJournal(store).status()).toEqual(corrupt);
      expect(opened.scopeBlock("any")).toEqual({ reason: "evidence-lost", cause: "CORRUPT" });
      expect(JSON.parse(store.data.get(SESSION_JOURNAL_QUARANTINE_KEY)!).raw).toBe(raw);
      for (const operation of ["begin", "settle", "markUnknown", "recoverInFlight"] as const) {
        const liveStore = new FakeSessionStore();
        const live = openSessionJournal(liveStore);
        begin(live, 1);
        liveStore.data.set(SESSION_JOURNAL_KEY, raw);
        if (operation === "begin") expect(begin(live, 2)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
        if (operation === "settle") expect(live.settle("intent-1", "CONFIRMED", null)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
        if (operation === "markUnknown") expect(live.markUnknown("intent-1", "TAB_RESUMED")).toBe(false);
        if (operation === "recoverInFlight") expect(live.recoverInFlight("TAB_RESUMED")).toBe(0);
        expect(live.status()).toEqual(corrupt);
        expect(peekSessionJournal(liveStore)).toEqual(corrupt);
        expect(openSessionJournal(liveStore).status()).toEqual(corrupt);
      }
    });
  }

  it("distinguishes integer safety from integer-ness and detects a wrong digest", () => {
    expect(Number.isInteger(M + 1)).toBe(true);
    expect(Number.isSafeInteger(M + 1)).toBe(false);
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_KEY, blob({ digest: "0".repeat(64) }));
    expect(openSessionJournal(store).status()).toEqual(corrupt);
    store.data.clear();
    store.data.set(SESSION_JOURNAL_KEY, blob());
    expect(openSessionJournal(store).status()).toEqual({ kind: "ready" });
  });

  it("acquires the last safe load, then refuses all writes on subsequent opens without touching storage", () => {
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_KEY, blob({ loads: M - 1, nextSeq: 4 }, [
      { ...journalRecord, loadNo: M - 1 },
      { ...journalRecord, seq: 2, intentRef: "intent-2", outcome: "CONFIRMED", code: null, loadNo: M - 1 },
      { ...journalRecord, seq: 3, intentRef: "intent-3", outcome: "IN_FLIGHT", code: null, loadNo: M - 1 },
    ]));
    const last = openSessionJournal(store);
    expect(last.status()).toEqual({ kind: "ready" });
    expect(last.load()).toBe(M);
    // The last acquired page can still allocate and settle a safe sequence.
    expect(begin(last, 4)).toMatchObject({ ok: true });
    expect(last.settle("intent-4", "CONFIRMED", null).ok).toBe(true);
    // Include records from load M, so load exhaustion cannot mislabel them as current.
    expect(begin(last, 5)).toMatchObject({ ok: true });
    const raw = store.data.get(SESSION_JOURNAL_KEY);
    const sets = store.sets;
    for (let i = 0; i < 3; i += 1) {
      const blocked = openSessionJournal(store);
      expect(blocked.status()).toEqual({ kind: "unavailable", cause: "COUNTER_EXHAUSTED" });
      expect(blocked.load()).toBe(M);
      expect(blocked.records().map((r) => r.intentRef)).toEqual(last.records().map((r) => r.intentRef));
      expect(blocked.records()[4]).toMatchObject({ outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD", loadNo: M });
      expect(blocked.recoveredCount()).toBe(1);
      expect(begin(blocked, 6)).toEqual({ ok: false, reason: "UNAVAILABLE" });
      expect(blocked.settle("intent-5", "CONFIRMED", null)).toEqual({ ok: false, reason: "UNAVAILABLE" });
      expect(blocked.markUnknown("intent-5", "TAB_RESUMED")).toBe(false);
      expect(blocked.recoverInFlight("TAB_RESUMED")).toBe(0);
      expect(blocked.scopeBlock("subject-1")).toEqual({ reason: "unavailable", cause: "COUNTER_EXHAUSTED" });
      expect(blocked.scopeBlock("other")).toEqual(blocked.scopeBlock("subject-1"));
      expect(blocked.verify()).toEqual(blocked.status());
      expect(store.data.get(SESSION_JOURNAL_KEY)).toBe(raw);
      expect(store.sets).toBe(sets);
      expect(store.data.has(SESSION_JOURNAL_QUARANTINE_KEY)).toBe(false);
      expect(peekSessionJournal(store)).toEqual(blocked.status());
    }
  });

  it("allocates the final safe sequence, refuses further begins, and still settles without increments", () => {
    const store = new FakeSessionStore();
    const writes: string[] = [];
    const set = store.setItem.bind(store);
    store.setItem = (key, value) => { writes.push(value); set(key, value); };
    store.data.set(SESSION_JOURNAL_KEY, blob({ loads: M - 2, nextSeq: M - 1 }, [{ ...journalRecord, seq: M - 2, loadNo: M - 2 }]));
    const journal = openSessionJournal(store);
    expect(journal.status()).toEqual({ kind: "ready" });
    expect(begin(journal, M - 1)).toMatchObject({ ok: true, record: { seq: M - 1, loadNo: M - 1 } });
    expect(journal.nextSeq()).toBe(M);
    const before = store.data.get(SESSION_JOURNAL_KEY);
    const sets = store.sets;
    expect(begin(journal, M)).toEqual({ ok: false, reason: "COUNTER_EXHAUSTED" });
    expect(store.data.get(SESSION_JOURNAL_KEY)).toBe(before);
    expect(store.sets).toBe(sets);
    expect(journal.settle(`intent-${M - 1}`, "CONFIRMED", null)).toMatchObject({ ok: true });
    expect(journal.nextSeq()).toBe(M);
    expect(journal.load()).toBe(M - 1);
    expect(peekSessionJournal(store)).toMatchObject({ kind: "ready" });
    const reopened = openSessionJournal(store);
    expect(reopened.status()).toEqual({ kind: "ready" });
    expect(reopened.nextSeq()).toBe(M);
    expect(reopened.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved", record: { seq: M - 2, outcome: "UNKNOWN" } });
    expect(begin(reopened, M)).toEqual({ ok: false, reason: "COUNTER_EXHAUSTED" });
    for (const text of writes) {
      const env = JSON.parse(text);
      for (const n of [env.loads, env.nextSeq, ...env.records.flatMap((r: { seq: number; loadNo: number }) => [r.seq, r.loadNo])]) {
        expect(Number.isSafeInteger(n) && n > 0).toBe(true);
      }
    }
  });

  it("checks changed storage while dirty and retains UNKNOWN over older valid evidence", () => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    const older = store.data.get(SESSION_JOURNAL_KEY)!;
    begin(journal, 1);
    const lastWritten = store.data.get(SESSION_JOURNAL_KEY)!;
    store.partialThenThrow = 10;
    store.faultOnce = true;
    expect(journal.markUnknown("intent-1", "JOURNAL_SETTLE_FAILED")).toBe(false);
    expect(store.data.get(SESSION_JOURNAL_KEY)).toBe(lastWritten);
    expect(journal.verify()).toEqual({ kind: "ready" });
    expect(journal.records()[0]?.outcome).toBe("UNKNOWN");
    store.data.set(SESSION_JOURNAL_KEY, older);
    expect(journal.verify()).toEqual({ kind: "ready" });
    const restored = store.data.get(SESSION_JOURNAL_KEY)!;
    expect(restored).not.toBe(older);
    const reopened = openSessionJournal(store);
    expect(reopened.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved", record: { outcome: "UNKNOWN", code: "JOURNAL_SETTLE_FAILED" } });
    expect(reopened.nextSeq()).toBe(2);
    expect(begin(reopened, 1)).toEqual({ ok: false, reason: "DUPLICATE_INTENT" });
    // A later failed write restores the verified forward extension.
    const extended = store.data.get(SESSION_JOURNAL_KEY);
    store.partialThenThrow = 10;
    store.faultOnce = true;
    expect(begin(journal, 2)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
    expect(store.data.get(SESSION_JOURNAL_KEY)).toBe(extended);
    store.data.set(SESSION_JOURNAL_KEY, blob({ nextSeq: M + 1 }));
    expect(journal.verify()).toEqual(corrupt);
    expect(openSessionJournal(store).status()).toEqual(corrupt);
  });
});

it("restores clean history and the load/sequence counters when storage is rolled back", () => {
  const store = new FakeSessionStore();
  openSessionJournal(store);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  const journal = openSessionJournal(store);
  expect(begin(journal, 1).ok).toBe(true);
  expect(journal.settle("intent-1", "UNKNOWN", "TAB_RESUMED").ok).toBe(true);
  const latest = store.getItem(SESSION_JOURNAL_KEY);
  store.data.set(SESSION_JOURNAL_KEY, older);
  expect(journal.verify()).toEqual({ kind: "ready" });
  expect([journal.load(), journal.nextSeq()]).toEqual([2, 2]);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(latest);
  const reopened = openSessionJournal(store);
  expect(reopened.scopeBlock("subject-1")).toMatchObject({ reason: "unresolved" });
  expect(begin(reopened, 1)).toEqual({ ok: false, reason: "DUPLICATE_INTENT" });
});

it.each(["before write", "during readback"])("retains a forward intent first observed %s when storage rolls back", timing => {
  const store = new FakeSessionStore();
  const journal = openSessionJournal(store);
  expect(begin(journal, 1).ok).toBe(true);
  expect(journal.settle("intent-1", "UNKNOWN", "RESPONSE_LOST").ok).toBe(true);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  const other = openSessionJournal(store);
  expect(begin(other, 2).ok).toBe(true);
  const newer = store.getItem(SESSION_JOURNAL_KEY)!;
  store.data.set(SESSION_JOURNAL_KEY, older);

  const get = store.getItem.bind(store);
  const set = store.setItem.bind(store);
  if (timing === "before write") {
    store.getItem = key => {
      const value = get(key);
      if (key === SESSION_JOURNAL_KEY) store.data.set(key, newer);
      return value;
    };
  } else {
    store.setItem = (key, value) => set(key, key === SESSION_JOURNAL_KEY ? newer : value);
  }
  expect(begin(journal, 2, "different-scope")).toEqual({ ok: false, reason: "WRITE_REFUSED" });
  expect(get(SESSION_JOURNAL_KEY)).toBe(newer);
  store.getItem = get;
  store.setItem = set;

  store.data.set(SESSION_JOURNAL_KEY, older);
  expect(journal.verify()).toEqual({ kind: "ready" });
  expect(journal.records()).toEqual(other.records());
  expect([journal.load(), journal.nextSeq()]).toEqual([2, 3]);
  expect(get(SESSION_JOURNAL_KEY)).toBe(newer);

  const reopened = openSessionJournal(store);
  expect(reopened.scopeBlock("subject-2")).toMatchObject({ reason: "unresolved", record: { intentRef: "intent-2", outcome: "UNKNOWN" } });
  expect([reopened.load(), reopened.nextSeq()]).toEqual([3, 3]);
  expect(begin(reopened, 2)).toEqual({ ok: false, reason: "DUPLICATE_INTENT" });
});

it.each(["before write", "during readback"])("checkpoints the earlier intent when begin detects rollback %s", timing => {
  const store = new FakeSessionStore();
  openSessionJournal(store);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  const journal = openSessionJournal(store);
  expect(begin(journal, 1).ok).toBe(true);

  const get = store.getItem.bind(store);
  let rollBack = true;
  store.getItem = key => {
    const value = get(key);
    if (key === SESSION_JOURNAL_KEY && rollBack && timing === "before write") {
      rollBack = false;
      // The gate sees the trusted value, but the pre-write comparison sees the rollback.
      store.data.set(key, older);
    }
    return value;
  };
  const set = store.setItem.bind(store);
  store.setItem = (key, value) => {
    if (key === SESSION_JOURNAL_KEY && rollBack && timing === "during readback") {
      rollBack = false;
      set(key, older);
    } else {
      set(key, value);
    }
  };

  expect(begin(journal, 2)).toEqual({ ok: false, reason: "WRITE_REFUSED" });
  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
  expect(reopened.records()).toMatchObject([{ intentRef: "intent-1", outcome: "UNKNOWN" }]);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([2, 2]);
  expect(reopened.scopeBlock("subject-1")).toMatchObject({ reason: "evidence-lost" });
  expect(begin(reopened, 2)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
});

it("rejects equal-counter outcome rollback and adopts a legitimate forward extension", () => {
  const store = new FakeSessionStore();
  const journal = openSessionJournal(store);
  expect(begin(journal, 1).ok).toBe(true);
  const running = store.getItem(SESSION_JOURNAL_KEY)!;
  expect(journal.settle("intent-1", "CONFIRMED", null).ok).toBe(true);
  const confirmed = store.getItem(SESSION_JOURNAL_KEY);
  store.data.set(SESSION_JOURNAL_KEY, running);
  expect(journal.verify()).toEqual({ kind: "ready" });
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(confirmed);
  const other = openSessionJournal(store);
  expect(begin(other, 2).ok).toBe(true);
  expect(other.settle("intent-2", "UNKNOWN", null).ok).toBe(true);
  expect(journal.verify()).toEqual({ kind: "ready" });
  expect([journal.load(), journal.nextSeq()]).toEqual([2, 3]);
  expect(journal.scopeBlock("subject-2")).toMatchObject({ reason: "unresolved" });
});

it("quarantines a rollback when restoration fails and reopens with trusted history and counters", () => {
  const store = new FakeSessionStore();
  openSessionJournal(store);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  const journal = openSessionJournal(store);
  expect(begin(journal, 1).ok).toBe(true);
  expect(journal.markUnknown("intent-1", "TAB_RESUMED")).toBe(true);
  expect(begin(journal, 2).ok).toBe(true);
  store.data.set(SESSION_JOURNAL_KEY, older);
  const set = store.setItem.bind(store);
  store.setItem = (key, value) => {
    if (key !== SESSION_JOURNAL_KEY) set(key, value);
  };
  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(journal.verify()).toEqual(lost);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(older);
  expect(journal.records()).toMatchObject([
    { intentRef: "intent-1", outcome: "UNKNOWN", code: "TAB_RESUMED" },
    { intentRef: "intent-2", outcome: "IN_FLIGHT" },
  ]);
  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toEqual([
    journal.records()[0],
    { ...journal.records()[1], outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
  ]);
  expect(reopened.recoveredCount()).toBe(1);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([2, 3]);
  expect(reopened.scopeBlock("subject-1")).toMatchObject({ reason: "evidence-lost" });
  expect(begin(reopened, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  const again = openSessionJournal(store);
  expect(again.records()).toEqual(reopened.records());
  expect(again.recoveredCount()).toBe(0);
});

it("keeps a newer pending intent when its earlier outcome contradicts a quarantined UNKNOWN", () => {
  const store = new FakeSessionStore();
  const first = openSessionJournal(store);
  const second = openSessionJournal(store);
  expect(begin(first, 1).ok).toBe(true);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  store.throwOnSet = true;
  expect(first.markUnknown("intent-1", "JOURNAL_SETTLE_FAILED")).toBe(false);
  store.throwOnSet = false;
  expect(second.settle("intent-1", "CONFIRMED", null).ok).toBe(true);
  expect(begin(second, 2).ok).toBe(true);
  const newer = store.getItem(SESSION_JOURNAL_KEY);

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(first.verify()).toEqual(lost);
  expect([first.load(), first.nextSeq()]).toEqual([2, 3]);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(newer);
  store.data.set(SESSION_JOURNAL_KEY, older);
  expect(second.verify()).toEqual(lost);
  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toMatchObject([
    { intentRef: "intent-1", outcome: "UNKNOWN", code: "JOURNAL_SETTLE_FAILED" },
    { intentRef: "intent-2", outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
  ]);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([2, 3]);
  expect(begin(reopened, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
});

it("keeps a pending intent appended after another journal recovered a rolled-back confirmation", () => {
  const store = new FakeSessionStore();
  const first = openSessionJournal(store);
  expect(begin(first, 1).ok).toBe(true);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  expect(first.settle("intent-1", "CONFIRMED", "ATTACH_CONFIRMED").ok).toBe(true);

  store.data.set(SESSION_JOURNAL_KEY, older);
  const second = openSessionJournal(store);
  expect(second.records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" });
  expect(begin(second, 2).ok).toBe(true);
  const newer = store.getItem(SESSION_JOURNAL_KEY);

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(first.verify()).toEqual(lost);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(newer);
  expect(first.records()).toEqual([
    { ...second.records()[0], outcome: "CONFIRMED", code: "ATTACH_CONFIRMED" },
    second.records()[1],
  ]);
  expect([first.load(), first.nextSeq()]).toEqual([2, 3]);

  store.data.set(SESSION_JOURNAL_KEY, older);
  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toEqual([
    first.records()[0],
    { ...first.records()[1], outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
  ]);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([2, 3]);
  expect(reopened.scopeBlock("subject-2")).toMatchObject({ reason: "evidence-lost" });
  expect(begin(reopened, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
});

it("checkpoints an unresolved intent appended at an older load while retaining the load high-water mark", () => {
  const store = new FakeSessionStore();
  const first = openSessionJournal(store);
  expect(begin(first, 1).ok).toBe(true);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  openSessionJournal(store);
  openSessionJournal(store);
  expect(first.verify()).toEqual({ kind: "ready" });
  expect([first.load(), first.nextSeq()]).toEqual([3, 2]);
  const trusted = first.records()[0];

  store.data.set(SESSION_JOURNAL_KEY, older);
  const second = openSessionJournal(store);
  const pending = begin(second, 2);
  expect(pending).toMatchObject({ ok: true, record: { seq: 2, outcome: "IN_FLIGHT", loadNo: 2 } });
  expect([second.load(), second.nextSeq()]).toEqual([2, 3]);
  const branch = store.getItem(SESSION_JOURNAL_KEY);

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(first.verify()).toEqual(lost);
  expect(first.records()).toEqual([trusted, second.records()[1]]);
  expect([first.load(), first.nextSeq()]).toEqual([3, 3]);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(branch);

  store.data.set(SESSION_JOURNAL_KEY, older);
  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toEqual([
    trusted,
    { ...second.records()[1], outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
  ]);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([3, 3]);
  expect(reopened.scopeBlock("subject-2")).toMatchObject({ reason: "evidence-lost" });
  expect(begin(reopened, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
});

it("checkpoints both sides of a rollback fork, including intents that reuse a sequence and reference", () => {
  const store = new FakeSessionStore();
  const options = { budget: { ...SESSION_JOURNAL_BUDGET, maxRecords: 3 } };
  const initial = openSessionJournal(store, options);
  expect(begin(initial, 1).ok).toBe(true);
  expect(initial.settle("intent-1", "CONFIRMED", null).ok).toBe(true);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;

  openSessionJournal(store, options);
  const first = openSessionJournal(store, options);
  expect(begin(first, 2, "first-branch").ok).toBe(true);
  expect(first.markUnknown("intent-2", "TAB_RESUMED")).toBe(true);
  const trusted = first.records();

  store.data.set(SESSION_JOURNAL_KEY, older);
  const second = openSessionJournal(store, options);
  expect(begin(second, 2, "second-branch").ok).toBe(true);
  expect(begin(second, 3).ok).toBe(true);
  const branch = store.getItem(SESSION_JOURNAL_KEY);
  const fork = [...trusted, ...second.records().slice(1)];

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(first.verify()).toEqual(lost);
  expect(first.records()).toEqual(fork);
  expect([first.load(), first.nextSeq()]).toEqual([3, 4]);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(branch);

  // Only the quarantine reader accepts a snapshot with forked identities.
  const primaryOnly = new FakeSessionStore();
  primaryOnly.data.set(SESSION_JOURNAL_KEY, store.getItem(SESSION_JOURNAL_QUARANTINE_KEY)!);
  expect(openSessionJournal(primaryOnly).status()).toEqual({ kind: "evidence-lost", cause: "CORRUPT" });

  store.data.set(SESSION_JOURNAL_KEY, older);
  expect(second.verify()).toEqual(lost);
  expect(second.records()).toEqual(fork);
  const reopened = openSessionJournal(store, options);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toEqual([
    ...trusted,
    ...fork.slice(2).map(record => ({ ...record, outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" })),
  ]);
  expect(reopened.recoveredCount()).toBe(2);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([3, 4]);
  expect(reopened.scopeBlock("new-scope")).toMatchObject({ reason: "evidence-lost" });
  expect(begin(reopened, 4)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  expect(reopened.settle("intent-2", "CONFIRMED", null)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });

  const again = openSessionJournal(store, options);
  expect(again.records()).toEqual(reopened.records());
  expect(again.recoveredCount()).toBe(0);
});

it.each(["UNKNOWN", "IN_FLIGHT"] as const)("keeps a divergent journal's %s suffix across a second rollback under quota", outcome => {
  const store = new FakeSessionStore();
  const first = openSessionJournal(store);
  expect(begin(first, 1).ok).toBe(true);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  store.throwOnSet = true;
  expect(first.markUnknown("intent-1", "JOURNAL_SETTLE_FAILED")).toBe(false);
  store.throwOnSet = false;
  const [firstRecord] = first.records();

  const second = openSessionJournal(store);
  expect(second.records()[0]).toMatchObject({ outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" });
  expect(begin(second, 2).ok).toBe(true);
  if (outcome === "UNKNOWN") expect(second.settle("intent-2", "UNKNOWN", "RESPONSE_LOST").ok).toBe(true);
  const pending = second.records()[1];
  const recovered = { ...pending, outcome: "UNKNOWN", code: outcome === "UNKNOWN" ? "RESPONSE_LOST" : "RECOVERED_AFTER_RELOAD" };
  const newer = store.getItem(SESSION_JOURNAL_KEY)!;
  const trusted = blob({ loads: 1, nextSeq: 2 }, [firstRecord]);
  store.quota = trusted.length;

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(first.verify()).toEqual(lost);
  expect(store.getItem(SESSION_JOURNAL_QUARANTINE_KEY)).toBe(trusted);
  expect(first.records()).toEqual([firstRecord, pending]);
  expect([first.load(), first.nextSeq()]).toEqual([2, 3]);
  expect(begin(first, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  expect(first.settle("intent-2", "CONFIRMED", null)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  // Also reopen a marker written in the earlier wrapped format.
  if (outcome === "UNKNOWN") {
    store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, JSON.stringify({ v: 1, cause: lost.cause, raw: trusted }));
  }
  const marker = store.getItem(SESSION_JOURNAL_QUARANTINE_KEY);
  store.throwOnSet = true;
  const refused = openSessionJournal(store);
  expect(refused.status()).toEqual(lost);
  expect(refused.records()).toEqual([firstRecord, recovered]);
  expect(refused.recoveredCount()).toBe(outcome === "IN_FLIGHT" ? 1 : 0);
  expect([refused.load(), refused.nextSeq()]).toEqual([2, 3]);
  expect(store.getItem(SESSION_JOURNAL_QUARANTINE_KEY)).toBe(marker);
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(newer);
  store.throwOnSet = false;
  store.quota = newer.length;

  store.data.set(SESSION_JOURNAL_KEY, older);
  expect(second.verify()).toEqual(lost);
  expect([second.load(), second.nextSeq()]).toEqual([2, 3]);

  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toEqual([firstRecord, recovered]);
  expect([reopened.load(), reopened.nextSeq()]).toEqual([2, 3]);
  expect(begin(reopened, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(older);

  if (outcome === "IN_FLIGHT") {
    const [firstRecord, abandoned] = second.records();
    const late = blob({ loads: 2, nextSeq: 3 }, [firstRecord, { ...abandoned, outcome: "CONFIRMED", code: null }]);
    store.data.set(SESSION_JOURNAL_KEY, late);
    expect(openSessionJournal(store).records()).toEqual(reopened.records());
    expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(late);
  }

  store.data.set(SESSION_JOURNAL_KEY, older);
  const again = openSessionJournal(store);
  expect(again.status()).toEqual(lost);
  expect(again.records()).toEqual(reopened.records());
  expect([again.load(), again.nextSeq()]).toEqual([2, 3]);
  expect(begin(again, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(older);
});

it.each([
  { timing: "during readback", marker: "empty" },
  { timing: "after verification", marker: "empty" },
  { timing: "during readback", marker: "installed" },
  { timing: "after verification", marker: "replaced" },
  { timing: "during readback", marker: "removed again" },
])("preserves a competing write when storage rolls back again $timing with quarantine $marker", ({ timing, marker }) => {
  const store = new FakeSessionStore();
  const journal = openSessionJournal(store);
  const older = store.getItem(SESSION_JOURNAL_KEY)!;
  expect(begin(journal, 1).ok).toBe(true);
  expect(journal.markUnknown("intent-1", "TAB_RESUMED")).toBe(true);
  const other = openSessionJournal(store);
  expect(begin(other, 2).ok).toBe(true);
  const newer = store.getItem(SESSION_JOURNAL_KEY)!;
  const pending = other.records();
  const markerRecord = { ...journalRecord, scope: "marker-scope", intentRef: "marker-intent", loadNo: 3 };
  const markerSnapshot = blob({ loads: 3, nextSeq: 4 }, [markerRecord]);
  store.data.set(SESSION_JOURNAL_KEY, older);
  const set = store.setItem.bind(store);
  let replace = true;
  let replaceMarker = marker === "replaced" || marker === "removed again";
  store.setItem = (key, value) => {
    if (key === SESSION_JOURNAL_KEY && replace) {
      replace = false;
      set(key, newer);
      if (marker === "installed") set(SESSION_JOURNAL_QUARANTINE_KEY, markerSnapshot);
    } else if (key === SESSION_JOURNAL_QUARANTINE_KEY && replaceMarker) {
      replaceMarker = false;
      set(key, markerSnapshot);
    } else {
      set(key, value);
    }
  };
  const get = store.getItem.bind(store);
  store.getItem = key => {
    const value = get(key);
    if (key === SESSION_JOURNAL_KEY && value === newer && timing === "during readback") {
      store.data.set(key, older);
    }
    if (key === SESSION_JOURNAL_QUARANTINE_KEY && marker === "removed again" && value === markerSnapshot) {
      store.data.delete(key);
    }
    return value;
  };

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  expect(journal.verify()).toEqual(lost);
  expect(get(SESSION_JOURNAL_KEY)).toBe(timing === "during readback" ? older : newer);
  const checkpoint = marker === "empty" ? pending : [markerRecord, ...pending];
  const counters = marker === "empty" ? [2, 3] : [3, 4];
  expect(journal.records()).toEqual(checkpoint);
  expect([journal.load(), journal.nextSeq()]).toEqual(counters);

  store.data.set(SESSION_JOURNAL_KEY, older);
  const reopened = openSessionJournal(store);
  expect(reopened.status()).toEqual(lost);
  expect(reopened.records()).toEqual([
    ...checkpoint.slice(0, -1),
    { ...pending[1], outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
  ]);
  expect([reopened.load(), reopened.nextSeq()]).toEqual(counters);
  expect(begin(reopened, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
});

it.each(["before checkpoint write", "during checkpoint readback"])("keeps both quarantine markers and newer primary history on reopen when the marker changes %s", timing => {
  const store = new FakeSessionStore();
  const older = blob({ nextSeq: 2 }, [journalRecord]);
  const pending = { ...journalRecord, seq: 2, intentRef: "intent-2", scope: "subject-2", loadNo: 2, outcome: "IN_FLIGHT", code: null };
  const newer = blob({ loads: 2, nextSeq: 3 }, [journalRecord, pending]);
  const fork = { ...journalRecord, scope: "fork-scope", loadNo: 3 };
  const replacement = blob({ loads: 3, nextSeq: 2 }, [fork]);
  store.data.set(SESSION_JOURNAL_KEY, newer);
  store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, older);

  const get = store.getItem.bind(store);
  const set = store.setItem.bind(store);
  let changed = false;
  store.getItem = key => {
    const value = get(key);
    if (!changed && timing === "before checkpoint write" && key === SESSION_JOURNAL_KEY) {
      changed = true;
      set(SESSION_JOURNAL_QUARANTINE_KEY, replacement);
    }
    return value;
  };
  store.setItem = (key, value) => {
    if (!changed && timing === "during checkpoint readback" && key === SESSION_JOURNAL_QUARANTINE_KEY) {
      changed = true;
      set(key, replacement);
    } else {
      set(key, value);
    }
  };

  const lost = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
  const first = openSessionJournal(store);
  expect(changed).toBe(true);
  expect(first.status()).toEqual(lost);
  expect(first.records()).toEqual([
    journalRecord, fork, { ...pending, outcome: "UNKNOWN", code: "RECOVERED_AFTER_RELOAD" },
  ]);
  expect(first.recoveredCount()).toBe(1);
  expect([first.load(), first.nextSeq()]).toEqual([3, 3]);
  expect(get(SESSION_JOURNAL_KEY)).toBe(newer);

  set(SESSION_JOURNAL_KEY, older);
  const again = openSessionJournal(store);
  expect(again.status()).toEqual(lost);
  expect(again.records()).toEqual(first.records());
  expect(again.recoveredCount()).toBe(0);
  expect([again.load(), again.nextSeq()]).toEqual([3, 3]);
  expect(begin(again, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
});

it.each(["scope", "outcome"] as const)("fences a divergent rewrite of a trusted UNKNOWN's %s", field => {
  const store = new FakeSessionStore();
  const journal = openSessionJournal(store);
  expect(begin(journal, 1).ok).toBe(true);
  expect(journal.markUnknown("intent-1", "TAB_RESUMED")).toBe(true);
  const trusted = store.getItem(SESSION_JOURNAL_KEY)!;
  const env = JSON.parse(trusted);
  env.records[0][field] = field === "scope" ? "rewritten" : "CONFIRMED";
  const rewritten = blob({ loads: env.loads, nextSeq: env.nextSeq }, env.records);
  store.data.set(SESSION_JOURNAL_KEY, rewritten);
  expect(journal.verify()).toEqual({ kind: "evidence-lost", cause: "LOST_DURING_SESSION" });
  expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(rewritten);
  expect(journal.records()).toMatchObject([
    { scope: "subject-1", outcome: "UNKNOWN" },
    ...(field === "scope" ? [{ scope: "rewritten", outcome: "UNKNOWN" }] : []),
  ]);
  expect(journal.scopeBlock("subject-1")).toMatchObject({ reason: "evidence-lost" });
  expect(openSessionJournal(store).records()).toEqual(journal.records());
});

describe("ambiguous journal JSON", () => {
  const corrupt = { kind: "evidence-lost", cause: "CORRUPT" };
  const confirmed = { ...journalRecord, seq: 2, intentRef: "intent-2", outcome: "CONFIRMED", code: null };
  const valid = blob({ loads: 8, nextSeq: 3 }, [journalRecord, confirmed]);
  const ambiguous = duplicateMember(valid, "outcome", "UNKNOWN", "out\\u0063ome");

  it.each([
    ["v", 1], ["loads", 1], ["nextSeq", 99], ["records", []], ["digest", "damaged"],
    ["seq", 1], ["intentRef", "other"], ["scope", "other"], ["contextTag", TAG],
    ["outcome", "IN_FLIGHT"], ["code", null], ["loadNo", 2],
  ] as const)("rejects literal and escaped duplicate %s despite a valid surviving digest", (key, earlier) => {
    for (const spelling of [key, `\\u${key.charCodeAt(0).toString(16).padStart(4, "0")}${key.slice(1)}`]) {
      const raw = duplicateMember(valid, key, earlier, spelling);
      const env = JSON.parse(raw);
      expect(env).toEqual(JSON.parse(valid));
      expect(env.digest).toBe(sha256Hex(JSON.stringify([env.v, env.loads, env.nextSeq, env.records])));
      const store = new FakeSessionStore();
      store.data.set(SESSION_JOURNAL_KEY, raw);
      expect(peekSessionJournal(store)).toEqual(corrupt);
      expect(store.sets).toBe(0);
      expect(store.getItem(SESSION_JOURNAL_KEY)).toBe(raw);
      const journal = openSessionJournal(store);
      expect(journal.status()).toEqual(corrupt);
      expect(journal.records()).toEqual([]);
      expect(store.getItem(SESSION_JOURNAL_KEY)).toBeNull();
      expect(JSON.parse(store.getItem(SESSION_JOURNAL_QUARANTINE_KEY)!)).toEqual({ v: 1, cause: "CORRUPT", raw });
      expect(openSessionJournal(store).status()).toEqual(corrupt);
    }
  });

  it.each(["begin", "settle", "markUnknown", "recoverInFlight"])("checks changed evidence during %s", operation => {
    const store = new FakeSessionStore();
    const journal = openSessionJournal(store);
    expect(begin(journal, 1).ok).toBe(true);
    const answer = blob({ nextSeq: 2 }, [{ ...journalRecord, outcome: "CONFIRMED", code: null }]);
    store.data.set(SESSION_JOURNAL_KEY, duplicateMember(answer, "outcome", "IN_FLIGHT"));
    const refused = { ok: false, reason: "EVIDENCE_LOST" };
    if (operation === "begin") expect(begin(journal, 2)).toEqual(refused);
    if (operation === "settle") expect(journal.settle("intent-1", "CONFIRMED", null)).toEqual(refused);
    if (operation === "markUnknown") expect(journal.markUnknown("intent-1", "LOST")).toBe(false);
    if (operation === "recoverInFlight") expect(journal.recoverInFlight("TAB_RESUMED")).toBe(0);
    expect(journal.status()).toEqual(corrupt);
    expect(journal.records()).toEqual([]);
    expect(journal.scopeBlock("subject-1")).toMatchObject({ reason: "evidence-lost" });
  });

  const wrap = (raw: string) => JSON.stringify({ v: 1, cause: "LOST_DURING_SESSION", raw });
  it.each([
    duplicateMember(wrap(valid), "v", 0),
    duplicateMember(wrap(valid), "cause", "CORRUPT"),
    duplicateMember(wrap(valid), "raw", "", "r\\u0061w"),
    duplicateMember(valid, "loads", 2),
    ambiguous,
    wrap(ambiguous),
  ])("excludes ambiguous quarantine evidence %#", marker => {
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, marker);
    expect(peekSessionJournal(store).kind).toBe("evidence-lost");
    const journal = openSessionJournal(store);
    expect(journal.status().kind).toBe("evidence-lost");
    expect([journal.load(), journal.nextSeq()]).toEqual([0, 0]);
    expect(journal.records()).toEqual([]);
    expect(begin(journal, 3)).toEqual({ ok: false, reason: "EVIDENCE_LOST" });
  });

  it("keeps only validated history when the checkpoint changes during readback", () => {
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, wrap(blob()));
    store.data.set(SESSION_JOURNAL_KEY, blob({ nextSeq: 2 }, [journalRecord]));
    const write = store.setItem.bind(store);
    store.setItem = (key, value) => {
      write(key, value);
      if (store.sets === 1) store.data.set(key, wrap(ambiguous));
    };
    const journal = openSessionJournal(store);
    expect(store.sets).toBe(2);
    for (const page of [journal, openSessionJournal(store)]) {
      expect(page.records()).toEqual([journalRecord]);
      expect([page.load(), page.nextSeq()]).toEqual([1, 2]);
      expect(page.status().kind).toBe("evidence-lost");
    }
  });

  it("allows escaped names in sibling records and large fork checkpoints", () => {
    const store = new FakeSessionStore();
    store.data.set(SESSION_JOURNAL_KEY, valid.replaceAll('"outcome":', '"out\\u0063ome" \r\n:'));
    expect(openSessionJournal(store).records()).toEqual([journalRecord, confirmed]);
    store.data.clear();
    const forks = Array.from({ length: 110 }, (_, i) => ({ ...journalRecord, scope: `fork-${i}` }));
    const snapshot = blob({ nextSeq: 2 }, forks);
    expect(snapshot.length).toBeGreaterThan(SESSION_JOURNAL_BUDGET.maxBytes);
    store.data.set(SESSION_JOURNAL_QUARANTINE_KEY, wrap(snapshot));
    expect(openSessionJournal(store).records()).toEqual(forks);
  });

  it("bounds scanning before version classification and skips quoted syntax", () => {
    const store = new FakeSessionStore();
    const peek = (raw: string) => {
      store.data.set(SESSION_JOURNAL_KEY, raw);
      return peekSessionJournal(store);
    };
    const future = JSON.stringify({ v: 2, extra: [{ text: '\\"}, "v": [{{' }] });
    expect(peek(future)).toEqual({ kind: "evidence-lost", cause: "UNSUPPORTED_VERSION" });
    expect(peek(duplicateMember(future, "v", 1))).toEqual(corrupt);
    expect(peek(`{"v":2,"x":${"[".repeat(32)}${"]".repeat(32)}}`)).toEqual(corrupt);
    expect(peek(JSON.stringify({ v: 2, ...Array(64).fill(1) }))).toEqual(corrupt);
    for (const raw of ['}', '{"v":2]', '{"v":"', '{"v":"\\', '{"v":2,}']) expect(peek(raw)).toEqual(corrupt);
  });
});
