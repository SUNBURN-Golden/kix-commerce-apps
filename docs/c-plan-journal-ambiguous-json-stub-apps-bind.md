# Reject ambiguous session journal JSON

## Scope and owner ruling

App-local stub hardening, audit floor A2, `contract_change=NO`. This extends
[session recovery](c-session-recovery-stub-apps-bind.md) and
[counter integrity](c-plan-journal-counter-integrity-stub-apps-bind.md).

M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce.

The journey still stops at `accept_trade`. `placeHold` stays unbound and neither
`capture` nor `settle_capture` is composed or sent. HTTP behavior, protocol pins,
public interfaces and commerce bindings are unchanged.

## Storage and parsing boundaries

Version 1 keeps `kix-session-journal` and `kix-session-journal-quarantine`.
The active journal still checks 12,288 bytes before parsing and allows 32 records.
A quarantine checkpoint can hold multiple forks and exceed both limits.

The private scanner in `session-journal.ts` walks strings with escape handling
before parsing the whole document. Each open object has its own set of decoded
member names. For example, `"outcome"` and `"out\u0063ome"` collide even when
their values agree. Closing the object releases its set. The scan permits 32 open
containers and 64 names per object. These implementation bounds leave room for
v1 and ordinary unsupported versions. JSON.parse checks the remaining syntax.

## Failure and recovery behavior

An ambiguous active envelope reports `evidence-lost/CORRUPT` on inspection.
Opening or verifying it uses the existing quarantine path and holds all scopes
under `SESSION_EVIDENCE_LOST`. An ambiguous marker or direct snapshot supplies
no history. A valid `LOST_DURING_SESSION` wrapper retains its fence even if its
serialized `raw` envelope fails independent validation. Both initial reads and
checkpoint conflicts merge only validated branches. A late answer after evidence
loss is an observation and cannot authorize a replacement send.

## Acceptance evidence

| Test surface | Evidence |
| --- | --- |
| Journal fixtures and inspection | Earlier literal and escaped duplicates across all five envelope and seven record fields collapse to the original object and recomputed digest under ordinary parsing. Inspection refuses them without writes. |
| Active journal | Open, reopen, begin, settle, markUnknown and recoverInFlight reject ambiguous evidence, including a later record with conflicting outcomes. |
| Quarantine | Duplicate v, cause and raw, direct and wrapped snapshots, and replacement during checkpoint readback cannot contribute ambiguous counters or records. A valid 110-fork snapshot survives. |
| Controller | Injection before open, before run and after begin causes zero submissions and zero attaches. Verification and settlement tests keep a held confirmation observation-only with one original submission across resume and reload. |
| Compatibility | Escapes, whitespace, sibling objects, malformed input, depth and width bounds, unsupported versions, counter exhaustion, storage faults and historical recovery are covered. |

## Verification ledger

Local Node 22.24.0 and npm 11.21.2. An initial clean install supplied the missing
dependencies. The CI sequence repeated it after focused testing.

| Command | Result |
| --- | --- |
| `KIX_REQUIRE_GATE=0 npm test -w @kix/protocol-adapter -- test/session-journal.test.ts test/session-recovery-controller.test.ts test/gate-json.test.ts test/gate-numeric-safety.test.ts test/http-transport-hardening.test.ts` | 378 passed |
| `npm exec -w @kix/web -- vitest run test/session-recovery.test.tsx test/session-recovery-interactions.test.tsx` | 27 passed |
| `npm ci` | Passed twice. npm reported 13 moderate, 5 high and 4 critical vulnerabilities. Dependencies unchanged. |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `KIX_REQUIRE_GATE=0 npm test` | 3,322 adapter, 1,789 web and 6 cold-entry tests passed. 107 adapter tests skipped. |
| `npm run lint` | Passed |
| `npm run deps:check` | Passed |
| `npm run cycle-check` | Passed across all three workspaces |
| `npm run budget` | Passed with 158,722 initial JS and 757,598 total gzip bytes |
| `npm run typecheck:e2e` | Passed |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | All floors met. Line coverage was 92.02% for the adapter and 94.50% for web. |
| `git diff --check` | Passed |
| `git diff --exit-code HEAD -- packages/protocol-adapter/src/commerce-bindings.ts` | Passed, unchanged |

Hosted exact-head CI, live gate and browser E2E, accessibility, visual and
runtime budget jobs were outside this local stub run.

## Residual limitations

Retention remains `UNDETERMINED`. The digest detects damage but cannot
authenticate a deliberately substituted, internally consistent journal.
Browser storage can disappear or be copied. These checks provide no durability,
exactly-once execution or production qualification.
