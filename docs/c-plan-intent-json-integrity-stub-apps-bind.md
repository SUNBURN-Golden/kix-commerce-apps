# Session intent JSON integrity

## Scope and owner ruling

This A2 app-local stub change (`contract_change=NO`) covers booking, Core desks and resale session recovery.

> M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce

Core composition ends at `accept_trade`. The hold remains unbound. No capture or settlement command is composed. The [commerce journey](c-int-commerce-journey-apps-bind.md) and [resale journey](kix-resale-journey-binding-apps-bind.md) bindings, protocol pins and transport remain unchanged.

## Storage and parsing boundaries

The [storage inventory](c-untrusted-render-csp-stub-apps-bind.md) still applies. Both modes retain v1 keys for Core booking by encoded event ID, FSM and resale by mode, gift by gift ID, and consent and organizer by event ID. Organizer creation shares the Core booking key. Both event-only and inventory-digest invitation keys remain readable.

Following the [journal ambiguity precedent](c-plan-journal-ambiguous-json-stub-apps-bind.md), the web reader scans quoted tokens before native document parsing can discard duplicate names. It compares decoded names per object without normalization, checks all decoded strings for lone surrogates and reports only a static syntax error. The largest v1 record has nine members. Only `lastConfirmed` needs a second object level. Arrays, deeper structures and extra members beyond nine are rejected. The scan is iterative and linear, with no new byte or event ID limit. Core desks and resale import the reader through the existing booking module to preserve lazy chunk initialization order.

## Failure and recovery behavior

Missing keys still yield null. Malformed or incompatible evidence and unavailable storage produce `SESSION_EVIDENCE_LOST`. Reopening cannot restore confirmations, receipts or market facts from those bytes or authorize a send. The stored string stays in place. Exact ownership comparisons, the deleted-owner sentinel and terminal cleanup rules remain unchanged. Valid records retain pin, scope, step and operation checks, prior confirmed history and the pending `UNKNOWN` fence. There is no automatic retry, deletion of invalid evidence or migration.

## Acceptance evidence

Local default-stub results on Node 22.24.0 and Google Chrome 157 with `KIX_E2E_CHROME=/usr/bin/google-chrome` and `KIX_E2E_NO_SANDBOX=1`. The focused matrix includes equal and conflicting duplicates, escaped names, malformed strings, deep structures, valid v1 history and repeated reloads with no dispatch.

| Command | Final result |
| --- | --- |
| `npm exec -w @kix/web -- vitest run test/intent-json.test.ts test/journey-desk.test.ts test/commerce-journey.test.tsx test/organizer-desk.test.ts test/gift-desk.test.ts test/consent-desk.test.ts test/resale-market.test.tsx test/entry-import-graph.test.ts` | 163 passed after build |
| `npm ci`, `npm run typecheck`, `npm run build` | Passed. Install reported 22 audit findings. Vite warned about circular chunks. |
| `KIX_REQUIRE_GATE=0 npm test` | 3,322 adapter passed, 107 skipped, 1,822 web and 6 cold-entry passed |
| `npm run budget` | Initial JS 158,722, initial CSS 4,997 and total 759,208 gzip bytes. All route limits passed. |
| `npm run lint`, `npm run deps:check`, `npm run cycle-check`, `npm run typecheck:e2e` | Passed |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | All floors met. Web lines 94.57%, functions 87.29%, branches 91.04% |
| `npm run audit:warn` | Warning-only exit 0 with two high-severity production findings |
| `npm run test:e2e`, `npm run test:budget`, `npm run test:visual`, `npm run test:a11y` | 284, 9, 123 and 451 passed respectively |

Node 22.22.3 rendered Korean day periods in English. The clean rerun used 22.24.0 without snapshot changes. Initial browser runs on Chrome 157 and Chromium 145 were stopped after resale timeouts. A direct built-page check exposed premature access to the journey source. Sharing the booking import fixed initialization, and the final browser suites passed on system Chrome.

## Unresolved boundaries

Retention, TTL, authoritative reconciliation and production recovery remain **UNDETERMINED**. Structural validation cannot authenticate otherwise valid substituted evidence. Hosted CI and live-gate execution remain outside this local stub evidence.
