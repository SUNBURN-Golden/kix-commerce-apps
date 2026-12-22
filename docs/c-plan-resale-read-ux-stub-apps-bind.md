# Resale fixture reads and recovery

A2 · contract_change=NO · local stub evidence for `/resale/market` and `/resale/market/demo-001`.

The closed fixture disclosure uses the existing adapter for all six reads. The active query and its localized state share an atomic status region outside the busy controls. All buttons share one synchronous pending guard. Selector values define a panel lifetime. Navigation invalidates its outstanding request before lazy unmount. A different query in a reply is treated as unavailable. Neither mounting nor reconnecting sends a request.

| Observation | What the user can do |
| --- | --- |
| Loading | Wait with keyboard focus intact. Repeated activation sends nothing. |
| FIXTURE_ONLY | Review listing rows or the localized empty state, listing and settlement gate, right, presentation or settlement facts. Only a truncated page with a cursor offers another page, preserving actor, limit and the accepted watermark. |
| CUT_AVAILABLE | Explicitly request the first receipt through the returned cut with the original actor, operation or trace identity, and entire subject. |
| ACCEPTED | Review first-receipt evidence. A departed market-accept remains UNKNOWN with market-pay confirmed and the write disabled. |
| UNKNOWN | Acceptance cannot be established. No write or retry is authorized. |
| REFUSED | Review the status and localized reason. A missing record may be inaccessible. Unknown errors receive generic copy. |
| Unavailable | Review independent facts already on the page. No continuation survives a failed read. |
| NOT_BOUND | Browser loopback policy prevents the read. No transport workaround is offered. |

A continuation receives focus if the originating query still has focus. It remains mounted while pending and returns focus when it disappears unless the user moved elsewhere. Only stub or integration-gate observations and resale or settlement journal summaries are shown. The summary includes the entry count and optional logical time. Selectors, cursor, token, generation, digest, receipt payload, payment reference and exception details stay out of the read panel.

## Authority

M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce

The booking journey stops at accept_trade. The existing placeHold decision and all command bindings remain unchanged. Product search, detail, variants, quotes, offers, trade history and price series remain NOT_BOUND. No production or truth flag, protocol pin, transport or budget changed.

KIX option 2 of 2026-12-04 remains in force at 621f2e2. The correlated direct loopback reply is the coverage authority. A fresh reader cannot independently detect a substituted, otherwise-consistent reply. See the [decision and reproduction table](kix-pin-621f2e2-resale-read-apps-bind.md) and [receipt evidence](kix-pin-621f2e2-resale-read-pr-body.md). PG, keys and mainnet remain mock. Durable recovery, retention, economic finality, production operation and SLOs remain undetermined.

## Local evidence

The initial install used the default Node 24.24.0. The clean install and verification used Node 22.24.0. Chrome commands used exported `KIX_E2E_CHROME=/usr/bin/google-chrome` and `KIX_E2E_NO_SANDBOX=1` with Chrome 157.0.8103.78. Commands ran from the repository root unless shown otherwise.

| Command | Result |
| --- | --- |
| `cd apps/web && ../../node_modules/.bin/vitest run test/resale-fixture-reads.test.tsx test/resale-market.test.tsx test/i18n-coverage.test.ts` | 64 passed after fixes and added cases |
| `npm ci` | Passed. npm reported 22 audit findings, 13 moderate, 5 high and 4 critical. Dependency files unchanged. |
| `npm run typecheck -w @kix/web`, `npm run typecheck`, `npm run typecheck:e2e` | Passed |
| `npm run build`, `npm run budget` | Passed. Gzip bytes for initial JS 158714 / 290000, initial CSS 4997, total 758909 / 802884. Every route passed. |
| `KIX_REQUIRE_GATE=0 npm test` | 3322 adapter, 1801 web and 6 cold tests passed. 107 skipped. |
| `npm run lint`, `npm run cycle-check`, `npm run deps:check` | Passed |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | All floors passed. Lines 92.02% adapter and 94.56% web. |
| `npm run test:e2e` | 284 passed across 54 files. The departed acceptance stayed at 12 sends through both reads and zero replacement sends after reload. |
| `npm run test:a11y` | 451 passed |
| `npm run test:budget` | 9 passed |
| `npm run test:visual` | 123 passed with unchanged baselines |
| `git diff --check`, `git diff --exit-code origin/main -- packages/protocol-adapter/src/commerce-bindings.ts .aiops docs/aiops .github/workflows/ci.yml` | Passed |

The first narrow run caught an inline display template and two grouped-digit expectations. The first Chrome run had four failures. Scoping the focus probe to the disclosure disambiguated pagination. Subscribing after the shell's arrival layout effect prevented a newly mounted reader from treating arrival as departure. The focused command `cd apps/e2e && ../../node_modules/.bin/vitest run tests/journeys/resale-market.e2e.test.ts -t 'announces fixture pages|keeps a departed acceptance'` passed all four cases but exited 1 because teardown requires the full matrix. The full rerun passed.

Hosted checks on the delivery head and live gate verification were not run here.
