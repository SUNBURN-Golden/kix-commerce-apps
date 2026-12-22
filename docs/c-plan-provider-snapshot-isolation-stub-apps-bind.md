# Synthetic provider snapshot isolation

## Scope and recorded ruling

Standalone node `c-plan-provider-snapshot-isolation-stub` on baseline `b6615de0024d1adaf98f9f1d61faf121e216ef82`, A2, contract_change=NO. The checkout has 60 entries in `.aiops/program.json` despite the supplied 18-node description. This work follows the explicit standalone request. No program metadata or draft tasks were used to expand scope.

M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce.

Composition ends at `accept_trade`. Neither `capture` nor `settle_capture` is composed or sent. `commit_trade`, `open_admission` and `admit` remain uncomposed. `placeHold` stays unbound with `reserve_listing` as its considered action. No desk mapping or protocol pin changes.

## Ownership boundaries and preserved interfaces

The [synthetic journey](c-provider-connected-journey-stub-apps-bind.md) keeps the same port, outcomes, public types and projections. In `refresh()`, a ready response is copied with `structuredClone` inside the read error boundary. Sandbox checks, the watermark floor, eligibility, scope and write targets use that private copy. A failed copy follows the unknown read path and clears the snapshot when applied. The [read invalidation barrier](audit-9-fix-apps-bind.md), context checks and older-read handling remain in effect.

Each `state()` publishes a new snapshot graph alongside detached context, counters, history, receipt references, late evidence and quarantine entries. A failed publication returns an unavailable view with a null snapshot and nonempty detail. It neither changes private evidence nor notifies listeners. No port object is modified or frozen.

## Acceptance and regression evidence

- Separate port and consumer cases mutate snapshot metadata, environment, account, both orders, nested facets, array membership and non-claims. Later state and projection match an independent baseline. The next read uses the accepted watermark.
- Guest and unqualified actors remain fenced for all four steps with zero submits. A return alone cannot enable issue or refund through a forged payment observation.
- The clean sequence rejects forged targets locally. Exactly four original requests reach the stub with the accepted versions, actor, context, sandbox and applicable checkout or payment references. Editing a published stale view cannot restore freshness.
- Late observation and held-response tests mutate scope, outcome, context, receipt references, late evidence and quarantine records. UNKNOWN stays fenced across refresh and context change. Failed copies preserve the fence. Older reads leave equal values with distinct object identities.
- All five provider browser cases passed for success, rejection, UNKNOWN, NOT_BOUND and one attempt.

## Actual local verification and bundle measurements

Node 22.24.0, npm 10.9.8, Chrome 157.0.8103.78. The four browser commands used exported `KIX_E2E_CHROME=/usr/bin/google-chrome` and `KIX_E2E_NO_SANDBOX=1`. The initial Node 22.22.3 run passed installation, focused tests, typecheck, build and adapter tests. ICU 78.2 rendered Korean afternoon clocks as PM, causing 13 web failures. Repeated those checks on Node 22.24.0 with ICU 78.3, which rendered 오후. Locale code and snapshots are unchanged.

| Command | Result on Node 22.24.0 |
| --- | --- |
| `npm ci` | Passed, 535 packages installed. npm reported 13 moderate, 5 high and 4 critical findings across the dependency tree. |
| `KIX_REQUIRE_GATE=0 npm test -w @kix/protocol-adapter -- test/provider-controller.test.ts test/provider-journey.test.ts` | 71 passed |
| `npm exec -w @kix/web -- vitest run test/provider-journey.test.tsx` | 24 passed |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `KIX_REQUIRE_GATE=0 npm test` | Adapter 3,333 passed and 107 skipped including live-gate cases. Web 1,822 passed plus 6 entry tests passed. |
| `npm run budget` | Passed all route and growth checks. Initial JS 158,719 gzip bytes under both 282,000 and 290,000. Initial CSS 4,997. Total 759,289 of 802,884. |
| `npm run lint` | Passed |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | All floors passed. Line coverage 92.02% adapter and 94.57% web. |
| `npm run deps:check` | Passed |
| `npm run cycle-check` | Passed, 374 files, 22 warnings, no circular imports |
| `npm run audit:warn` | Exit 0, two high-severity production findings involving React Router. No dependency changes. |
| `npm run typecheck:e2e` | Passed |
| `npm run test:budget` | 9 passed |
| `npm run test:e2e` | 284 passed, Node emitted MaxListenersExceededWarning on output streams |
| `npm run test:a11y` | 451 passed, 89/89 keyboard cells |
| `KIX_VISUAL_UPDATE=0 npm run test:visual` | 123 passed |
| `git diff --check` | Passed |
| `git diff --exit-code -- .aiops docs/aiops .github/workflows apps/web/bundle-budget.json apps/web/test/entry-import-graph.test.ts package.json package-lock.json packages/protocol-adapter/src/commerce-bindings.ts` | Passed, empty diff |
| `sha256sum packages/protocol-adapter/src/commerce-bindings.ts` | `83816276bc2c281161ad4df78c91d5696051c276e839c6d327dc026348d45249` |

Hosted Commerce apps CI, including import-cycle and Typecheck, build, and test (stub), still requires verification on the supervisor's delivery commit. No live gate was run.

## UNDETERMINED, exclusions and STOP conditions

Isolation protects against changes after acceptance. It grants no authority to new source evidence. Real provider integration, authoritative qualification, unspecified amounts, refund policy, UNKNOWN retention and authoritative resolution remain UNDETERMINED. The provider journey remains synthetic with integration-http NOT_BOUND and all production and truth claims false. No real payment, issuance, admission, refund execution or external provider call occurs. No unmerged contract, new command, policy decision, credentials, paid service, hardware or production runtime was needed. No STOP condition arose.
