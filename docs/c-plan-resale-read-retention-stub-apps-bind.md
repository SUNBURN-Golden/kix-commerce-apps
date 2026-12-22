# Synthetic resale read retention

## Scope and authority

`c-plan-resale-read-retention-stub` · `contract_change=NO` · audit floor A2

Each in-process `StubResaleReads` instance keeps its own fixture evidence for at most its lifetime.
The [resale read transport](kix-pin-621f2e2-resale-read-apps-bind.md) and
[resale point-cut checks](c-plan-resale-point-cut-stub-apps-bind.md) retain their existing authority.
This change leaves schemas, transport, pins, bindings and runtime flags unchanged.

## Local retention limits

| Evidence | Entries per instance | Scope and behavior |
| --- | ---: | --- |
| Synthetic watermarks | 64 | One FIFO for resale and settlement |
| Pagination cursors | 128 | One FIFO across actors and page sizes |
| Recovery receipts | 128 | Existing independent FIFO across both sources |
| Operation and trace identities | 2,048 | Existing shared slot limit with saturation |

The first two limits are local engineering choices. With fewer cuts than receipts, a cut can expire from
the map while its receipt still supports a new explicit cut request. Each new distinct key beyond capacity
displaces the earliest inserted key. Reading or reissuing a retained key preserves its place.
Eviction removes current membership. Identical inputs can issue the same deterministic token again.
The stub keeps no eviction history and offers no permanent revocation guarantee.

## Read and recovery outcomes

For a well-formed request, the response retains the requested `query` and the following fields.

| Missing evidence | Result |
| --- | --- |
| Evicted `minimum_watermark` on `list_open_listings`, `get_listing`, `get_right`, `get_presentation` or `get_settlement` | `kind: "REFUSED", status: 422, error: "READ_WATERMARK_UNMET", retry_granted: false` |
| Evicted `cursor` on `list_open_listings` | `kind: "REFUSED", status: 422, error: "READ_CURSOR_REFUSED", retry_granted: false` |
| Evicted `through` on `get_operation_recovery` | `kind: "FIXTURE_ONLY", source: "stub", observation: { status: "UNKNOWN", retry_granted: false }` |

Minimum watermark validation precedes cursor validation. Neither a token hash nor a retained receipt
can replace missing cut evidence. A caller with a matching identity and receipt can explicitly ask for
`request_cut: true`. No automatic refresh or write retry follows evidence loss.

## Independent recovery fences

The supplied watermark must match the retained token, source, generation, journal position and
source-specific logical time. Recovery also checks the actor, operation identity, subject action,
field and ID, and requires a retained first receipt at or before the supplied position.
Read churn consumes no receipt or identity slots. Receipt eviction and identity saturation still
leave unavailable evidence `UNKNOWN`. A cursor remains scoped to its actor, limit and resale journal
position. Every accepted resale write clears all cursors.

## Verification evidence

The focused suite checked the exact FIFO suffix at 63, 64, 65 and 96 distinct resale cuts and
127, 128, 129 and 192 distinct cursors. It resumed the oldest surviving and newest entries,
checked actor and limit mismatches, and verified write invalidation. Recovery for the first clock
write returned `UNKNOWN` through the evicted first cut and `ACCEPTED` through cut 33.
Reissuing the first settlement cut at capacity left it first for eviction. An explicit request
after eviction reproduced that cut. The 129-write receipt and 2,048-slot identity tests passed.

Local checks used Node 22.24.0 on base `44c1580`.

| Command | Observed result |
| --- | --- |
| `npm ci` | Passed. npm reported 22 audit findings (13 moderate, 5 high, 4 critical). |
| `KIX_REQUIRE_GATE=0 npm test -w @kix/protocol-adapter -- test/resale-read-transport.test.ts` | 34 passed |
| `npm run typecheck` | Passed in both workspaces |
| `npm run build` | Passed. Vite warned about circular chunks involving journey-source and M05CrmWorkspace. |
| `KIX_REQUIRE_GATE=0 npm test` | 5,075 passed, 107 skipped |
| `npm run lint` | Passed |
| `npm run cycle-check` | Passed across all three workspaces with no circular imports |
| `npm run budget` | Passed all checks. Initial JS 158,720 / 290,000 gzip bytes, total 757,297 / 802,884. |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | Adapter passed. Five web tests timed out at 5 seconds. |
| `KIX_REQUIRE_GATE=0 VITEST_MIN_FORKS=1 VITEST_MAX_FORKS=2 npm run coverage:check` | All floors passed. Line coverage reached 91.99% for the adapter and 94.50% for web. |
| `git diff --check` and protected path comparison against `origin/main` | Passed. Bindings, workflow and program files unchanged. |

Hosted CI on the exact delivery head, including import-cycle and reviewed-gate verification, remains pending.

## Remaining limits and owner rulings

Product retention periods, session TTLs, durable recovery, production capacity and SLOs remain
`UNDETERMINED`. These entry counts bound only the two read maps. Stub remains the default and
production and truth flags remain false.

> M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce

KIX option 2 (2026-12-04) keeps the correlated direct loopback reply from the pinned gate
`621f2e2` as coverage authority, with one request and zero retry authority.
**KNOWN RESIDUAL** — a fresh reader does not independently detect a substituted, otherwise-consistent
reply. See the [decision record](kix-pin-621f2e2-resale-read-apps-bind.md) and
[reproduction evidence](kix-pin-621f2e2-resale-read-pr-body.md). PG, keys and mainnet remain mock.
