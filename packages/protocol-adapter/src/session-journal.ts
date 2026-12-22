import { sha256Hex } from "./sha256.js";

/**
 * A tab-session write-ahead journal for the synthetic session recovery desk.
 * The journal records an intent and its conflict scope before a write is sent,
 * and records the answer after. It lives in the tab's session storage and
 * nowhere else: no durable browser store, no server, no cookie.
 *
 * Rules, all tested:
 *  - The format is versioned and app-internal. It is not a public schema,
 *    operation, capability, or identifier, and nothing outside this app reads it.
 *  - A record holds only short ASCII tokens: a sequence number, an intent
 *    reference, a scope token, a context tag (a hash prefix, so actor labels
 *    never reach storage), an outcome, a code, and the load number. Free text
 *    and personal data are refused before they are stored.
 *  - A record is written before the write is sent. A failed or partial write,
 *    or a quota error, refuses the send. A failed write after the send leaves
 *    the scope locked UNKNOWN.
 *  - A corrupt, unsupported, or lost journal is quarantined and the session
 *    shows SESSION_EVIDENCE_LOST. Every scope is held. No new reference is
 *    issued to get around it.
 *  - There is no expiry, no timestamp, and no clear, remove, or evict call. A
 *    full journal refuses the next intent. How long a record is kept is
 *    UNDETERMINED, and nothing here removes a fence.
 *  - The integrity digest detects damage. It is not authentication.
 *
 * Browser storage can be cleared, lost, or copied with a duplicated tab. A
 * cleared tab looks the same as a new one. None of this is an exactly-once
 * guarantee.
 *
 * M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce.
 */

export const SESSION_JOURNAL_VERSION = 1;

export const SESSION_JOURNAL_KEY = "kix-session-journal";

export const SESSION_JOURNAL_QUARANTINE_KEY = "kix-session-journal-quarantine";

export const SESSION_EVIDENCE_LOST = "SESSION_EVIDENCE_LOST";

export interface SessionJournalBudget {
  maxRecords: number;
  maxBytes: number;
}

/** Implementation choices, not a product policy value. */
export const SESSION_JOURNAL_BUDGET: Readonly<SessionJournalBudget> = { maxRecords: 32, maxBytes: 12288 };

/** Retention is a product and legal value that nobody has set. */
export const SESSION_RETENTION_POLICY = "UNDETERMINED";

export const SESSION_OUTCOMES = ["IN_FLIGHT", "CONFIRMED", "REJECTED", "UNKNOWN"] as const;

export type SessionOutcome = (typeof SESSION_OUTCOMES)[number];

export const SESSION_RECOVERED_CODES = ["RECOVERED_AFTER_RELOAD", "TAB_RESUMED"] as const;

export const SESSION_SETTLE_FAILED_CODE = "JOURNAL_SETTLE_FAILED";

export interface SessionRecord {
  seq: number;
  intentRef: string;
  scope: string;
  contextTag: string;
  outcome: SessionOutcome;
  code: string | null;
  /** The page load that began this intent. */
  loadNo: number;
}

export interface SessionStorePort {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type EvidenceLostCause = "CORRUPT" | "UNSUPPORTED_VERSION" | "LOST_DURING_SESSION";

export type JournalStatus =
  | { kind: "ready" }
  | { kind: "evidence-lost"; cause: EvidenceLostCause }
  | { kind: "unavailable"; cause: "NO_STORE" | "WRITE_REFUSED" | "COUNTER_EXHAUSTED" };

export type JournalRefusal =
  | "FIELD_REFUSED"
  | "JOURNAL_FULL"
  | "WRITE_REFUSED"
  | "EVIDENCE_LOST"
  | "UNAVAILABLE"
  | "DUPLICATE_INTENT"
  | "COUNTER_EXHAUSTED";

export type BeginResult = { ok: true; record: SessionRecord } | { ok: false; reason: JournalRefusal };

export type SettleResult =
  | { ok: true; record: SessionRecord }
  | { ok: false; reason: "NO_RECORD" | "NOT_IN_FLIGHT" | "WRITE_REFUSED" | "EVIDENCE_LOST" | "UNAVAILABLE" | "FIELD_REFUSED" };

export type ScopeBlock =
  | { reason: "evidence-lost"; cause: EvidenceLostCause }
  | { reason: "unavailable"; cause: "NO_STORE" | "WRITE_REFUSED" | "COUNTER_EXHAUSTED" }
  | { reason: "unresolved"; record: SessionRecord; recovered: boolean; earlierLoad: boolean };

interface Envelope {
  v: number;
  loads: number;
  nextSeq: number;
  records: SessionRecord[];
}

const TOKEN = /^[A-Za-z0-9._:-]{1,64}$/;
const CODE = /^[A-Z0-9_]{1,32}$/;
const TAG = /^[0-9a-f]{16}$/;
const ENVELOPE_KEYS = ["v", "loads", "nextSeq", "records", "digest"];
const RECORD_KEYS = ["seq", "intentRef", "scope", "contextTag", "outcome", "code", "loadNo"];
const MAX_CODE = "X".repeat(32);

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function copyRecord(record: SessionRecord): SessionRecord {
  return {
    seq: record.seq,
    intentRef: record.intentRef,
    scope: record.scope,
    contextTag: record.contextTag,
    outcome: record.outcome,
    code: record.code,
    loadNo: record.loadNo,
  };
}

function digestOf(env: Envelope): string {
  return sha256Hex(JSON.stringify([env.v, env.loads, env.nextSeq, env.records]));
}

function serialize(env: Envelope): string {
  return JSON.stringify({ ...env, digest: digestOf(env) });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function incrementCounter(value: number): number | null {
  return isPositiveSafeInteger(value) && value < Number.MAX_SAFE_INTEGER ? value + 1 : null;
}

function parseRecord(value: unknown, loads: number, nextSeq: number): SessionRecord | null {
  if (!isPlainObject(value) || !sameKeys(value, RECORD_KEYS)) {
    return null;
  }
  const { seq, intentRef, scope, contextTag, outcome, code, loadNo } = value;
  if (!isPositiveSafeInteger(seq) || seq >= nextSeq || !isPositiveSafeInteger(loadNo) || loadNo > loads) {
    return null;
  }
  if ([intentRef, scope].some((token) => typeof token !== "string" || !TOKEN.test(token))) {
    return null;
  }
  if (typeof contextTag !== "string" || !TAG.test(contextTag)) {
    return null;
  }
  if (typeof outcome !== "string" || !(SESSION_OUTCOMES as readonly string[]).includes(outcome)) {
    return null;
  }
  if (code !== null && (typeof code !== "string" || !CODE.test(code))) {
    return null;
  }
  return copyRecord(value as unknown as SessionRecord);
}

type Parsed = { kind: "ok"; env: Envelope } | { kind: "bad"; cause: "CORRUPT" | "UNSUPPORTED_VERSION" };

// Bound open containers and names per object independently of the number
// of forked records in a checkpoint. JSON.parse handles the full grammar.
const MAX_JSON_DEPTH = 32;
const MAX_OBJECT_KEYS = 64;

function parseJournalJson(text: string): unknown {
  const stack: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "{" || char === "[") {
      if (stack.length >= MAX_JSON_DEPTH) throw new SyntaxError("Journal nesting limit");
      stack.push(char === "{" ? new Set<string>() : null);
    } else if (char === "}" || char === "]") {
      const container = stack.pop();
      if (container === undefined || (container === null) !== (char === "]")) {
        throw new SyntaxError("Unmatched journal delimiter");
      }
    } else if (char === '"') {
      const start = i;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
      }
      if (i >= text.length) throw new SyntaxError("Unterminated journal string");
      const keys = stack.at(-1);
      if (!keys) continue;
      const end = i + 1;
      while (i + 1 < text.length && /[ \t\r\n]/.test(text[i + 1])) i++;
      if (text[i + 1] !== ":") continue;
      if (keys.size >= MAX_OBJECT_KEYS) throw new SyntaxError("Journal member limit");
      const key: string = JSON.parse(text.slice(start, end));
      if (keys.has(key)) throw new SyntaxError("Duplicate journal member");
      keys.add(key);
    }
  }
  return JSON.parse(text);
}

/** Only the write-ahead envelope supplies a dispatch budget and requires unique sequences and references. */
function parseEnvelope(raw: string, budget?: SessionJournalBudget): Parsed {
  const bad = (cause: "CORRUPT" | "UNSUPPORTED_VERSION"): Parsed => ({ kind: "bad", cause });
  if (budget && byteLength(raw) > budget.maxBytes) {
    return bad("CORRUPT");
  }
  let value: unknown;
  try {
    value = parseJournalJson(raw);
  } catch {
    return bad("CORRUPT");
  }
  if (!isPlainObject(value)) {
    return bad("CORRUPT");
  }
  if (value.v !== SESSION_JOURNAL_VERSION) {
    return bad("UNSUPPORTED_VERSION");
  }
  if (!sameKeys(value, ENVELOPE_KEYS)) {
    return bad("CORRUPT");
  }
  const { loads, nextSeq, records, digest } = value;
  if (!isPositiveSafeInteger(loads) || !isPositiveSafeInteger(nextSeq)) {
    return bad("CORRUPT");
  }
  if (!Array.isArray(records) || (budget && records.length > budget.maxRecords) || typeof digest !== "string") {
    return bad("CORRUPT");
  }
  const parsed: SessionRecord[] = [];
  const seen = new Set<string>();
  let last = 0;
  for (const item of records) {
    const record = parseRecord(item, loads as number, nextSeq as number);
    if (record === null || record.seq < last || (budget && record.seq === last)) {
      return bad("CORRUPT");
    }
    const identity = budget ? record.intentRef : sessionIntentKey(record);
    if (seen.has(identity)) return bad("CORRUPT");
    last = record.seq;
    seen.add(identity);
    parsed.push(record);
  }
  const env: Envelope = { v: SESSION_JOURNAL_VERSION, loads: loads as number, nextSeq: nextSeq as number, records: parsed };
  if (digestOf(env) !== digest) {
    return bad("CORRUPT");
  }
  return { kind: "ok", env };
}

/** App-internal identity for validated journal records. The field formats exclude the separator. */
export function sessionIntentKey(record: SessionRecord): string {
  return [record.seq, record.intentRef, record.scope, record.contextTag, record.loadNo].join("|");
}

function extendsHistory(trusted: Envelope, candidate: Envelope): boolean {
  if (candidate.loads < trusted.loads || candidate.nextSeq < trusted.nextSeq ||
      candidate.records.length < trusted.records.length) return false;
  return candidate.records.every((record, index) => {
    const previous = trusted.records[index];
    if (previous === undefined) return record.seq >= trusted.nextSeq && record.loadNo >= trusted.loads;
    if (sessionIntentKey(record) !== sessionIntentKey(previous)) return false;
    // Only in-flight intents may change their outcome. UNKNOWN and all other
    // terminal results keep their original codes and cannot be resolved here.
    return record.outcome === previous.outcome ? record.code === previous.code : previous.outcome === "IN_FLIGHT";
  });
}

/** Retain forked intents for inspection, deduplicating shared history by full intent identity. */
function quarantinedHistory(trusted: Envelope, candidate: Envelope): Envelope {
  const loads = Math.max(trusted.loads, candidate.loads);
  const nextSeq = Math.max(trusted.nextSeq, candidate.nextSeq);
  const identities = new Set(trusted.records.map(sessionIntentKey));
  const additions = candidate.records.filter(record => !identities.has(sessionIntentKey(record)));
  if (additions.length === 0 && loads === trusted.loads && nextSeq === trusted.nextSeq) return trusted;
  // Keep the existing outcome for a shared intent and the original counters on each forked record.
  const records = [...trusted.records, ...additions].sort((left, right) => left.seq - right.seq).map(copyRecord);
  return { v: trusted.v, loads, nextSeq, records };
}

function readQuarantine(text: string): { cause: EvidenceLostCause; snapshot?: string } {
  try {
    const value: unknown = parseJournalJson(text);
    if (!isPlainObject(value)) return { cause: "CORRUPT" };
    const { v, cause, raw } = value;
    // Snapshots use the same envelope as the primary key and can hold records from multiple branches.
    if (v === SESSION_JOURNAL_VERSION && sameKeys(value, ENVELOPE_KEYS)) {
      return { cause: "LOST_DURING_SESSION", snapshot: text };
    }
    if (v === SESSION_JOURNAL_VERSION && (cause === "CORRUPT" || cause === "UNSUPPORTED_VERSION" || cause === "LOST_DURING_SESSION")) {
      return { cause, snapshot: cause === "LOST_DURING_SESSION" && typeof raw === "string" ? raw : undefined };
    }
  } catch {
    // A damaged quarantine entry still means evidence was lost.
  }
  return { cause: "CORRUPT" };
}

/** Refuses a changed key and restores only a failed write or a truncated prefix of it. */
function writeVerified(
  store: SessionStorePort,
  key: string,
  expected: string | null,
  text: string,
  observeConflict?: (raw: string | null) => void,
): boolean {
  let before: string | null;
  try {
    before = store.getItem(key);
  } catch {
    return false;
  }
  if (before !== expected) {
    observeConflict?.(before);
    return false;
  }
  if (text === expected) return true;

  let sawConflict = false;
  const readBack = () => {
    const observed = store.getItem(key);
    if ((sawConflict || observed !== expected) && (observed === null || !text.startsWith(observed))) {
      sawConflict = true;
      observeConflict?.(observed);
    }
    return observed;
  };
  try {
    store.setItem(key, text);
    if (readBack() === text) return true;
  } catch {
    // Check for a partial write before restoring.
  }
  try {
    const observed = readBack();
    if (!sawConflict && observed !== expected && observed !== null && text.startsWith(observed)) {
      if (expected === null) store.removeItem(key);
      else store.setItem(key, expected);
    }
  } catch {
    // Verification on the next operation will detect store damage.
  }
  return false;
}

export interface OpenSessionJournalOptions {
  budget?: SessionJournalBudget;
}

export interface BeginInput {
  intentRef: string;
  scope: string;
  contextTag: string;
}

export class SessionJournal {
  private env: Envelope | null = null;
  private current: JournalStatus = { kind: "ready" };
  private lastWritten: string | null = null;
  private recoveredAtOpen = 0;

  constructor(
    private readonly store: SessionStorePort | null,
    private readonly budget: SessionJournalBudget,
  ) {}

  status(): JournalStatus {
    return { ...this.current };
  }

  /** The stored load counter, retained even when no new load can be acquired. Zero without an envelope. */
  load(): number {
    return this.env === null ? 0 : this.env.loads;
  }

  /** How many unresolved intents the open turned into UNKNOWN. */
  recoveredCount(): number {
    return this.recoveredAtOpen;
  }

  records(): readonly SessionRecord[] {
    return this.env === null ? [] : this.env.records.map(copyRecord);
  }

  budgetInfo(): SessionJournalBudget & { usedRecords: number; usedBytes: number } {
    return {
      ...this.budget,
      usedRecords: this.env === null ? 0 : this.env.records.length,
      usedBytes: this.env === null ? 0 : byteLength(serialize(this.env)),
    };
  }

  /** The next sequence number. Intent references are derived from it, so they continue across loads. */
  nextSeq(): number {
    return this.env === null ? 0 : this.env.nextSeq;
  }

  // -- open ----------------------------------------------------------------

  open(): this {
    const store = this.store;
    if (store === null) {
      this.current = { kind: "unavailable", cause: "NO_STORE" };
      return this;
    }
    let quarantined: string | null;
    let raw: string | null;
    try {
      quarantined = store.getItem(SESSION_JOURNAL_QUARANTINE_KEY);
      raw = store.getItem(SESSION_JOURNAL_KEY);
    } catch {
      this.current = { kind: "unavailable", cause: "NO_STORE" };
      return this;
    }
    const parsed = raw === null ? null : parseEnvelope(raw, this.budget);
    if (quarantined !== null) {
      this.observeQuarantine(store, quarantined, parsed?.kind === "ok" ? parsed.env : null, true);
      return this;
    }
    if (parsed === null) {
      const fresh: Envelope = { v: SESSION_JOURNAL_VERSION, loads: 1, nextSeq: 1, records: [] };
      if (this.persist(fresh) !== null) {
        this.current = { kind: "unavailable", cause: "WRITE_REFUSED" };
        return this;
      }
      this.env = fresh;
      return this;
    }
    if (parsed.kind === "bad") {
      this.quarantine(raw, parsed.cause);
      return this;
    }
    const env = parsed.env;
    const nextLoad = incrementCounter(env.loads);
    this.recoveredAtOpen = this.markInFlight(env, "RECOVERED_AFTER_RELOAD");
    this.env = env;
    this.lastWritten = raw;
    if (nextLoad === null) {
      this.current = { kind: "unavailable", cause: "COUNTER_EXHAUSTED" };
      return this;
    }
    env.loads = nextLoad;
    // If persistence fails, the older in-flight rows recover again on reload.
    this.persist(env);
    return this;
  }

  private observeQuarantine(store: SessionStorePort, marker: string, candidate: Envelope | null, opening: boolean): void {
    const { cause, snapshot } = readQuarantine(marker);
    this.current = { kind: "evidence-lost", cause };
    if (cause !== "LOST_DURING_SESSION") return;
    const parsed = snapshot === undefined ? null : parseEnvelope(snapshot);
    this.checkpointQuarantine(store, marker, parsed?.kind === "ok" ? parsed.env : null, candidate, opening);
  }

  /** Fences a damaged or missing journal. */
  private quarantine(raw: string | null, cause: EvidenceLostCause): void {
    this.current = { kind: "evidence-lost", cause };
    this.env = null;
    const store = this.store;
    if (store === null) {
      return;
    }
    const marker = JSON.stringify({ v: SESSION_JOURNAL_VERSION, cause, raw: (raw ?? "").slice(0, this.budget.maxBytes) });
    if (!writeVerified(store, SESSION_JOURNAL_QUARANTINE_KEY, null, marker)) return;
    try {
      if (store.getItem(SESSION_JOURNAL_KEY) === raw) store.removeItem(SESSION_JOURNAL_KEY);
    } catch {
      // The quarantine entry already marks the session as lost.
    }
  }

  private quarantineHistory(history: Envelope): void {
    this.current = { kind: "evidence-lost", cause: "LOST_DURING_SESSION" };
    if (this.store !== null) this.checkpointQuarantine(this.store, null, null, history, false);
  }

  /** Checkpoint all observed branches before another rollback can hide them. */
  private checkpointQuarantine(
    store: SessionStorePort,
    expected: string | null,
    checkpoint: Envelope | null,
    candidate: Envelope | null,
    opening: boolean,
  ): void {
    const cause = "LOST_DURING_SESSION";
    let markerHistory = checkpoint;
    let markerChanged = false;
    const save = (text: string) => {
      markerChanged = false;
      return writeVerified(store, SESSION_JOURNAL_QUARANTINE_KEY, expected, text, marker => {
        if (marker === expected) return;
        markerChanged = true;
        expected = marker;
        const snapshot = marker === null ? undefined : readQuarantine(marker).snapshot;
        const parsed = snapshot === undefined ? null : parseEnvelope(snapshot);
        checkpoint = parsed?.kind === "ok" ? parsed.env : null;
        if (checkpoint !== null) {
          markerHistory = markerHistory === null ? checkpoint : quarantinedHistory(markerHistory, checkpoint);
        }
      });
    };
    const mergedHistory = () => markerHistory !== null && candidate !== null
      ? quarantinedHistory(markerHistory, candidate)
      : markerHistory ?? candidate;
    // A marker can change before comparison or during readback. Use the latest
    // observed bytes for the next comparison and keep history from every marker.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      markerChanged = false;
      const combined = mergedHistory();
      if (combined === null) return;

      const recovered = opening ? { ...combined, records: combined.records.map(copyRecord) } : combined;
      const count = opening ? this.markInFlight(recovered, "RECOVERED_AFTER_RELOAD") : 0;
      const savedRecovery = count > 0 && save(serialize(recovered));
      if (markerChanged) continue;
      if (savedRecovery || save(combined === checkpoint && expected !== null ? expected : serialize(combined))) {
        this.env = recovered;
        if (opening) this.recoveredAtOpen = count;
        return;
      }
      if (markerChanged) continue;
      if (expected !== null) break;
      // Under quota, save at least the earlier history or the session fence.
      if (this.env !== null && combined !== this.env && save(serialize(this.env))) break;
      if (!markerChanged && save(JSON.stringify({ v: SESSION_JOURNAL_VERSION, cause, raw: "" }))) break;
      if (!markerChanged) break;
    }
    // Retain all observed records and counters even when only a smaller checkpoint fits.
    const history = mergedHistory();
    if (history === null) return;
    this.env = history;
    if (opening) this.recoveredAtOpen = this.markInFlight(history, "RECOVERED_AFTER_RELOAD");
  }

  private markInFlight(env: Envelope, code: string): number {
    let count = 0;
    for (const record of env.records) {
      if (record.outcome === "IN_FLIGHT") {
        record.outcome = "UNKNOWN";
        record.code = code;
        count += 1;
      }
    }
    return count;
  }

  // -- store ---------------------------------------------------------------

  /** Writes the envelope and reads it back. Returns a refusal, or null when the store holds exactly this text. */
  private persist(
    env: Envelope,
    expected = this.lastWritten,
    observeConflict?: (raw: string | null) => void,
  ): "JOURNAL_FULL" | "WRITE_REFUSED" | null {
    const store = this.store;
    if (store === null) {
      return "WRITE_REFUSED";
    }
    const text = serialize(env);
    if (byteLength(text) > this.budget.maxBytes) {
      return "JOURNAL_FULL";
    }
    let history = this.env;
    let divergent = false;
    const observe = observeConflict ?? (raw => {
      if (history === null) return;
      const parsed = raw === null ? null : parseEnvelope(raw, this.budget);
      if (parsed?.kind === "bad") return;
      divergent ||= parsed === null || !extendsHistory(history, parsed.env);
      if (parsed === null) return;
      history = divergent ? quarantinedHistory(history, parsed.env) : parsed.env;
      if (!divergent) {
        // Future verification must compare against the newest history already observed.
        this.env = history;
        this.lastWritten = raw;
      }
    });
    if (!writeVerified(store, SESSION_JOURNAL_KEY, expected, text, observe)) {
      // A failed comparison can be the only observation of a rollback before reload.
      if (divergent && history !== null) this.quarantineHistory(history);
      return "WRITE_REFUSED";
    }
    this.lastWritten = text;
    return null;
  }

  private checkQuarantine(store: SessionStorePort): "EVIDENCE_LOST" | "UNAVAILABLE" | null {
    let marker: string | null;
    try {
      marker = store.getItem(SESSION_JOURNAL_QUARANTINE_KEY);
    } catch {
      this.current = { kind: "unavailable", cause: "NO_STORE" };
      return "UNAVAILABLE";
    }
    if (marker === null) return null;
    this.observeQuarantine(store, marker, this.env, false);
    return "EVIDENCE_LOST";
  }

  /** Compares the store with what this journal last wrote. A cleared or damaged store locks the session. */
  verify(): JournalStatus {
    if (this.current.kind !== "ready" || this.store === null) {
      return this.status();
    }
    if (this.checkQuarantine(this.store) !== null) return this.status();
    let raw: string | null;
    try {
      raw = this.store.getItem(SESSION_JOURNAL_KEY);
    } catch {
      this.current = { kind: "unavailable", cause: "NO_STORE" };
      return this.status();
    }
    if (raw === null) {
      // Nothing to copy aside. The quarantine entry carries the cause, so a reload stays lost.
      this.quarantine(null, "LOST_DURING_SESSION");
      return this.status();
    }
    if (raw === this.lastWritten) {
      return this.status();
    }
    const parsed = parseEnvelope(raw, this.budget);
    if (parsed.kind === "bad") {
      this.quarantine(raw, parsed.cause);
      return this.status();
    }
    if (this.env && !extendsHistory(this.env, parsed.env)) {
      const trusted = this.env;
      let candidate = parsed.env;
      // Capture competing history during restoration before another rollback can hide it.
      if (extendsHistory(candidate, trusted) && this.persist(trusted, raw, observed => {
        if (observed === null) return;
        const competing = parseEnvelope(observed, this.budget);
        if (competing.kind === "ok") candidate = quarantinedHistory(candidate, competing.env);
      }) === null) return this.status();
      this.quarantineHistory(quarantinedHistory(trusted, candidate));
    } else {
      this.env = parsed.env;
      this.lastWritten = raw;
    }
    return this.status();
  }

  private gateStatus(): "EVIDENCE_LOST" | "UNAVAILABLE" | null {
    const status = this.verify();
    if (status.kind === "evidence-lost") {
      return "EVIDENCE_LOST";
    }
    return status.kind === "unavailable" || this.env === null ? "UNAVAILABLE" : null;
  }

  // -- scope ---------------------------------------------------------------

  /** Why a scope may not take a new write. A null scope checks session-wide fences only. */
  scopeBlock(scope: string | null): ScopeBlock | null {
    if (this.current.kind === "evidence-lost") {
      return { reason: "evidence-lost", cause: this.current.cause };
    }
    if (this.current.kind === "unavailable" || this.env === null) {
      return { reason: "unavailable", cause: this.current.kind === "unavailable" ? this.current.cause : "NO_STORE" };
    }
    const record = this.env.records.find((item) => item.scope === scope && (item.outcome === "UNKNOWN" || item.outcome === "IN_FLIGHT"));
    if (record === undefined) {
      return null;
    }
    return {
      reason: "unresolved",
      record: copyRecord(record),
      recovered: (SESSION_RECOVERED_CODES as readonly string[]).includes(record.code ?? ""),
      earlierLoad: record.loadNo < this.env.loads,
    };
  }

  // -- writes --------------------------------------------------------------

  /** Records an intent before it is sent. A refusal means the caller must not send. */
  begin(input: BeginInput): BeginResult {
    const held = this.gateStatus();
    const store = this.store;
    if (held !== null || this.env === null || store === null) {
      return { ok: false, reason: held ?? "UNAVAILABLE" };
    }
    if (!TOKEN.test(input.intentRef) || !TOKEN.test(input.scope) || !TAG.test(input.contextTag)) {
      return { ok: false, reason: "FIELD_REFUSED" };
    }
    const env = this.env;
    if (env.records.some((record) => record.intentRef === input.intentRef)) {
      return { ok: false, reason: "DUPLICATE_INTENT" };
    }
    if (env.records.length >= this.budget.maxRecords) {
      return { ok: false, reason: "JOURNAL_FULL" };
    }
    const nextSeq = incrementCounter(env.nextSeq);
    if (nextSeq === null) {
      return { ok: false, reason: "COUNTER_EXHAUSTED" };
    }
    const record: SessionRecord = {
      seq: env.nextSeq,
      intentRef: input.intentRef,
      scope: input.scope,
      contextTag: input.contextTag,
      outcome: "IN_FLIGHT",
      code: null,
      loadNo: env.loads,
    };
    const next: Envelope = { ...env, nextSeq, records: [...env.records, record] };
    // Leave room for every open record to settle as UNKNOWN with the longest code, so a settle never overflows.
    const worst: Envelope = {
      ...next,
      records: next.records.map((item) => (item.outcome === "IN_FLIGHT" ? { ...item, outcome: "UNKNOWN" as const, code: MAX_CODE } : item)),
    };
    if (byteLength(serialize(worst)) > this.budget.maxBytes) {
      return { ok: false, reason: "JOURNAL_FULL" };
    }
    const failed = this.persist(next);
    if (failed !== null) {
      return { ok: false, reason: failed };
    }
    this.env = next;
    // A competing journal can quarantine the session without changing the primary key.
    const quarantined = this.checkQuarantine(store);
    if (quarantined !== null) return { ok: false, reason: quarantined };
    return { ok: true, record: copyRecord(record) };
  }

  /** Records the answer to an intent that is still in flight. */
  settle(intentRef: string, outcome: "CONFIRMED" | "REJECTED" | "UNKNOWN", code: string | null): SettleResult {
    if (code !== null && !CODE.test(code)) {
      return { ok: false, reason: "FIELD_REFUSED" };
    }
    const held = this.gateStatus();
    if (held !== null || this.env === null) {
      return { ok: false, reason: held ?? "UNAVAILABLE" };
    }
    const env = this.env;
    const found = env.records.find((item) => item.intentRef === intentRef);
    if (found === undefined) {
      return { ok: false, reason: "NO_RECORD" };
    }
    if (found.outcome !== "IN_FLIGHT") {
      return { ok: false, reason: "NOT_IN_FLIGHT" };
    }
    const record = { ...found, outcome, code };
    const next: Envelope = {
      ...env,
      records: env.records.map((item) => item === found ? record : item),
    };
    if (this.persist(next) !== null) {
      return { ok: false, reason: "WRITE_REFUSED" };
    }
    this.env = next;
    return { ok: true, record: copyRecord(record) };
  }

  /**
   * Locks an in-flight intent as UNKNOWN in memory, and in the store if it will
   * take the write. Used when the answer could not be recorded. Returns whether
   * the store holds it.
   */
  markUnknown(intentRef: string, code: string): boolean {
    if (this.gateStatus() !== null || this.env === null || !CODE.test(code)) {
      return false;
    }
    const target = this.env.records.find((item) => item.intentRef === intentRef);
    if (target === undefined || target.outcome !== "IN_FLIGHT") {
      return false;
    }
    target.outcome = "UNKNOWN";
    target.code = code;
    return this.persist(this.env) === null;
  }

  /** A tab resume: every intent still in flight becomes UNKNOWN. Returns how many. */
  recoverInFlight(code: string): number {
    if (this.verify().kind !== "ready" || this.env === null || !CODE.test(code)) {
      return 0;
    }
    const count = this.markInFlight(this.env, code);
    if (count > 0) this.persist(this.env);
    return count;
  }
}

/** Opens the journal. Opening counts one load and turns every unresolved intent into UNKNOWN. */
export function openSessionJournal(store: SessionStorePort | null, options: OpenSessionJournalOptions = {}): SessionJournal {
  return new SessionJournal(store, options.budget ?? SESSION_JOURNAL_BUDGET).open();
}


export type SessionJournalPeek =
  | { kind: "empty" }
  | { kind: "ready"; usedRecords: number; maxRecords: number; usedBytes: number; maxBytes: number; full: boolean }
  | { kind: "evidence-lost"; cause: EvidenceLostCause }
  | { kind: "unavailable"; cause: "NO_STORE" | "COUNTER_EXHAUSTED" };

/** Inspection only: no load increment, recovery, quarantine write, or removal. */
export function peekSessionJournal(store: Pick<SessionStorePort, "getItem"> | null, budget = SESSION_JOURNAL_BUDGET): SessionJournalPeek {
  if (store === null) return { kind: "unavailable", cause: "NO_STORE" };
  try {
    const marker = store.getItem(SESSION_JOURNAL_QUARANTINE_KEY);
    if (marker !== null) {
      return { kind: "evidence-lost", cause: readQuarantine(marker).cause };
    }
    const raw = store.getItem(SESSION_JOURNAL_KEY);
    if (raw === null) return { kind: "empty" };
    const parsed = parseEnvelope(raw, budget);
    if (parsed.kind !== "ok") return { kind: "evidence-lost", cause: parsed.cause };
    if (incrementCounter(parsed.env.loads) === null) return { kind: "unavailable", cause: "COUNTER_EXHAUSTED" };
    const usedBytes = byteLength(raw);
    const usedRecords = parsed.env.records.length;
    return { kind: "ready", usedRecords, usedBytes, ...budget, full: usedRecords >= budget.maxRecords || usedBytes >= budget.maxBytes };
  } catch {
    return { kind: "unavailable", cause: "NO_STORE" };
  }
}
