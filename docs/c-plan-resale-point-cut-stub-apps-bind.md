# Resale point reads and source watermarks

## Scope

`contract_change=NO`. The Node adapter applies the recovery receipt count check to two existing point reads. No pins, schemas, commands, dependencies or public interfaces changed.

## Pinned routes and subject counts

| POST path | Source | Vector | Subject count | Journal entries |
| --- | --- | --- | ---: | ---: |
| `/x-kix-contract-only/read/get_listing` | resale | resale.json | 5 | 27 |
| `/x-kix-contract-only/read/get_settlement` | settlement | settlement.json | 4 | 20 |

Both reads require a positive safe integer `body.accepted_entries <= accepted_through.journal_entries`. Other subjects can contribute journal entries, so equality is sufficient and a larger journal also qualifies. The check applies to both settlement identity alternatives.

## Validation and recovery

The dispatcher checks payload guards, schema, watermark safety, request digest and response semantics before calling `ResaleRecoveryAttempts.observePosition`. An invalid count raises `GATE_STATUS`. For each source the tests seed position 1, verify no observation for three invalid higher cuts, then verify exactly one observation for a valid reply.

## Fixture evidence

The tests use each query's first `expected.ok` vector under `packages/protocol-adapter/vendor/commerce-journey/reference/read_model/vectors/`. They preserve the full body and source clock shape, supply generation and token, and hash the actual request. Resale uses logical time 1500000. Settlement omits logical time.

| Subject count / journal entries | Listing | Settlement | Result |
| --- | --- | --- | --- |
| Original | 5 / 27 | 4 / 20 | FIXTURE_ONLY |
| Equal | 5 / 5 | 4 / 4 | FIXTURE_ONLY |
| Zero | 0 / 27 | 0 / 20 | GATE_STATUS |
| Unsafe | 2⁵³ / 27 | 2⁵³ / 20 | GATE_STATUS |
| Too large | 28 / 27 | 21 / 20 | GATE_STATUS |

Each HTTP attempt makes one mocked POST with manual redirects and no Idempotency-Key, retry or fallback. Both browser requests return `NOT_BOUND` before any exchange.

## Authority and remaining limits

Six Node loopback reads remain `FIXTURE_ONLY`. Seven product reads remain `NOT_BOUND`. The stub stays default, runtime_enabled stays false and production and truth flags stay false. Unresolved product policy remains UNDETERMINED.

M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce. The journey stops at `accept_trade` and `placeHold` remains unbound.

KIX owner decision 2026-12-04 09:52 KST, option 2. The correlated direct loopback reply from gate 621f2e2 remains the coverage authority. **KNOWN RESIDUAL** — a fresh reader cannot independently detect an otherwise-consistent substituted reply. Absolute position proof remains deferred. PG, keys and mainnet remain mock. The [decision record](kix-pin-621f2e2-resale-read-apps-bind.md) and [PR evidence](kix-pin-621f2e2-resale-read-pr-body.md) retain the original reproduction and receipt digest.

## Local verification

| Command | Result |
| --- | --- |
| `KIX_REQUIRE_GATE=0 npm test -w @kix/protocol-adapter -- test/resale-read-transport.test.ts` | Before fix 8 failed, 23 passed. After fix 31 passed. |
| `KIX_REQUIRE_GATE=0 npm test -w @kix/protocol-adapter` | 3,282 passed, 107 skipped |
| `npm ci` | Passed with 22 audit findings |
| `npm run typecheck` | Passed both workspaces |
| `npm run build` | Passed |
| `KIX_REQUIRE_GATE=0 npm test` | 5,072 passed including 6 cold-start tests, 107 skipped |
| `npm run lint` and `npm run cycle-check` | Passed, no circular imports |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | All floors met. Adapter lines 91.98%, web lines 94.50%. |
| `npm run budget` | Passed. Initial JS 158,717 gzip bytes, total 757,228 of 802,884. |
| `git diff --check`, `git diff --name-only`, `git diff --exit-code -- packages/protocol-adapter/src/commerce-bindings.ts` | Clean whitespace, two tracked adapter files changed, locked binding unchanged |

The focused and adapter runs used Node 22.22.3. Two full runs on that version failed 13 Korean clock checks with ICU 78.2. Installed Node 22.24.0 outside the worktree with `npm install --prefix /tmp/kix-point-node --no-audit --no-fund node-linux-x64@22.24.0`. On ICU 78.3, `npm test -w @kix/web -- test/component-gallery.test.tsx test/locale-instant-presentation.test.tsx` passed the regular web suite but exited 1 because the separate cold suite matched neither filter. The unfiltered install, typecheck, build and stub sequence passed on Node 22.24.0 without UI or snapshot changes.

Live gate suites were skipped without a protocol checkout. Hosted CI, including the stub and import-cycle jobs, still requires verification on the delivery head.
