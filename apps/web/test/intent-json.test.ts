import { describe, expect, it, vi } from "vitest";
import { commerceStepAfter } from "../../../packages/protocol-adapter/src/commerce-journey";
import { EVIDENCE_LOST, fsmAttemptScope, pinDigest, readBookingIntent } from "../src/booking-journey-intent";
import { intentScopeDigest, readCoreDeskIntent, readOrganizerIntent } from "../src/core-desk-intent";
import { parseIntentJson } from "../src/intent-json";
import { MarketJourneySession } from "../src/resale-journey-session";
import { memoryStore } from "./support/session-store";

const invalid = [
  '{"a":1,"a":1}', '{"a":1,"\\u0061" \t\r\n:2}', '{"a":{"x":0,"x":1}}',
  '{"a":{"b":{}}}', '{"a":[]}', "[".repeat(20000) + "]".repeat(20000),
  '{"a":'.repeat(20000) + "0" + "}".repeat(20000),
  '{"private":"\\q"}', '{"private":bad}', '{"a":"unfinished\\', '{"a":1', '{} trailing', '}{', '{"a":]}',
  ...["\ud800", "\udfff", "\\uD800", "\\uDFFF"].flatMap(s => ['{"' + s + '":1}', '{"a":"' + s + '"}']),
];

it("accepts two object levels, nine names, separate scopes and intact Unicode", () => {
  const row = { step: '한글 " \\ {}[] 🎟', a: 1, b: 2, c: 3, d: 4, e: 5, é: 6, "e\u0301": 7, lastConfirmed: { step: "🎟" } };
  expect(parseIntentJson(JSON.stringify(row).replace("🎟", "\\ud83c\\udf9f"))).toEqual(row);
  expect(() => parseIntentJson(JSON.stringify({ ...row, tenth: null }))).toThrow(SyntaxError);
});

it("rejects ambiguous, malformed and oversized structures without exposing input", () => {
  for (const raw of invalid) {
    expect(() => parseIntentJson(raw)).toThrow(new SyntaxError("Invalid intent JSON"));
  }
});

const base = { v: 1, pinDigest, mode: "stub" };
const attempt = (prefix: string, step: string, count = 1) => ({ step, operationId: prefix + ":" + count + ":" + step });
const fsm = (eventId: string) => {
  const prefix = "jrn:" + fsmAttemptScope(eventId);
  return { ...base, eventId, branch: "admission", ...attempt(prefix, "register-show", 2),
    lastConfirmed: attempt(prefix, "reservation-clock") };
};
const market = { ...base, operationId: "resale:12345678-1234-1234-1234-123456789abc", step: "market-accept",
  confirmed: "market-pay", listed: "LISTED", paid: "PAYMENT_NOTED" };
type Store = ReturnType<typeof memoryStore>;
const fixtures: { key: string; record: object; read: (store: Store) => unknown }[] = [
  { key: "kix-journey-intent:core:stub:x", record: { ...base, eventId: "x", branch: null,
    ...attempt("jrn:x", "prepare_trade"), lastConfirmed: attempt("jrn:x", "create_event") },
    read: store => readBookingIntent(store, "stub", "x") },
  { key: "kix-journey-intent:fsm:stub", record: fsm("한글🎟" + "a".repeat(1000)),
    read: store => readBookingIntent(store, "stub", commerceStepAfter) },
  { key: "kix-organizer-intent:stub:x", record: { ...base, desk: "organizer", scope: "x", scopeDigest: null,
    ...attempt("org:x", "close_sales"), lastConfirmed: attempt("org:x", "create_event") },
    read: store => readOrganizerIntent(store, "stub", "x") },
  { key: "kix-gift-intent:stub:x", record: { ...base, desk: "gift", scope: "x", scopeDigest: null,
    ...attempt("gft:x", "accept_gift"), lastConfirmed: attempt("gft:x", "offer_gift") },
    read: store => readCoreDeskIntent(store, "gift", "stub", "x") },
  { key: "kix-consent-intent:stub:x", record: { ...base, desk: "consent", scope: "x", scopeDigest: intentScopeDigest(["x"]),
    ...attempt("cns:x", "authorize_marketing"), lastConfirmed: attempt("cns:x", "set_consent") },
    read: store => readCoreDeskIntent(store, "consent", "stub", "x") },
  { key: "kix-resale-intent:stub", record: market,
    read: store => new MarketJourneySession({ advanceCommerceJourney: vi.fn() }, store, "stub").history },
];

describe.each(fixtures)("$key", ({ key, record, read }) => {
  const raw = JSON.stringify(record);
  it("preserves v1 history and rejects stale pins", () => {
    const store = memoryStore();
    expect(read(store)).toBeNull();
    store.setItem(key, raw);
    expect(read(store)).toEqual(record);
    store.setItem(key, JSON.stringify({ ...record, pinDigest: "stale" }));
    expect(read(store)).toBe(EVIDENCE_LOST);
  });

  it("holds malformed history even when the final member would validate", () => {
    const cases = [...invalid, raw.slice(0, -1), '{"st\\u0065p":null,' + raw.slice(1)];
    for (const [name, value] of Object.entries(record)) {
      for (const earlier of [null, value]) {
        cases.push('{"' + name + '":' + JSON.stringify(earlier) + ',' + raw.slice(1));
      }
    }
    if ("lastConfirmed" in record) {
      for (const name of ["step", "st\\u0065p", "operationId", "operation\\u0049d"]) {
        cases.push(raw.replace('"lastConfirmed":{', '"lastConfirmed":{"' + name + '":null,'));
      }
    }
    const store = memoryStore();
    for (const bad of cases) {
      store.setItem(key, bad);
      expect(read(store)).toBe(EVIDENCE_LOST);
      expect(store.getItem(key)).toBe(bad);
      expect(store.keys()).toEqual([key]);
    }
  });
});

it("rejects isolated surrogates even in otherwise matching FSM event IDs", () => {
  const store = memoryStore();
  for (const id of ["\ud800", "\udfff"]) {
    const raw = JSON.stringify(fsm(id));
    for (const text of [raw, raw.replace(JSON.stringify(id), '"' + id + '"')]) {
      store.setItem("kix-journey-intent:fsm:stub", text);
      expect(readBookingIntent(store, "stub", commerceStepAfter)).toBe(EVIDENCE_LOST);
    }
  }
});
