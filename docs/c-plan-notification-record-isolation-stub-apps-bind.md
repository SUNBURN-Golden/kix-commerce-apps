# Notification inbox action evidence isolation

## Scope and baseline

At `6c60415`, the controller retained the port's receipt and returned its private action record to callers. Edits through either reference could change what the synthetic `/notifications` desk rendered. This change isolates action evidence in the adapter. The web model already builds fresh destinations from a detached state snapshot.

## Ownership boundaries

- Dispatch copies the outgoing request and calls the port once. It copies the completed outcome inside the same error handler before constructing the private record. If copying fails, the source may already have acted. The controller records UNKNOWN and fences the resource.
- APPLIED, REJECTED and UNKNOWN each return a separate record with independent action, receipt and destination objects. The remaining fields are scalar. Neither the port nor the caller needs to freeze its objects.
- The existing unresolved entry retains the original request, grant generation, context, record and fence. Environment, domain, tenant and actor identify the resource. Changing role or session cannot release a fence. Only the original role on that resource can see retained request details.

## Acceptance and regression matrix

| Case | Observed behavior |
| --- | --- |
| Mark-read on `ntf-0001` | Editing the completed receipt, result or state leaves the reference, generation 1, null destination and both false declarations intact. The next action waits for a ready read and uses the reported generation. |
| Resolve on `ntf-0001` and `ntf-0002` | The rebuilt model and markup retain the original receipt lines, `trd-0001` with the `/receipts` link and `nqy-0001` with the inquiry control. |
| Rotated `ngr-0001` | The rejection retains GENERATION_STALE, the original action and no receipt. A caller-supplied success and destination never render. |
| Lost, refused or uncloneable answer | UNKNOWN preserves the unknown or refused phase. Editing the returned record, published state and FENCED result cannot change the original sequence or fence. Reads and navigation leave the port action count at one. |
| Context changes | Same-role reentry and returning from another actor or tenant restore unresolved evidence. Another role sees the fence without details. Leaving the buyer clears the sensitive `ntf-0004` destination and loaded `nqy-0002` material. |

## Verification

Local Node.js 22.24.0. The first install failed during a shared npm cache rename. The install and subsequent checks used an isolated temporary npm cache. npm reported 22 dependency vulnerabilities. Dependency versions and thresholds were unchanged.

| Command | Result |
| --- | --- |
| `npm ci` | Passed with isolated cache before focused tests and again before the full stub checks |
| `KIX_REQUIRE_GATE=0 npm test -w @kix/protocol-adapter -- test/notification-inbox-controller.test.ts test/notification-inbox.test.ts` | 7 failures before the fix, 79 passed after |
| `(cd apps/web && npx vitest run test/notification-inbox.test.tsx)` | 5 failures before the fix, 31 passed after |
| `npm run typecheck` | Passed both workspaces |
| `npm run build` | Passed |
| `KIX_REQUIRE_GATE=0 npm test` | Adapter 3,292 passed and 107 skipped. Web 1,789 plus 6 passed |
| `npm run lint` | Passed |
| `KIX_REQUIRE_GATE=0 npm run coverage:check` | All floors met |
| `npm run cycle-check` | No circular imports |
| `npm run budget` | Passed. Initial JS 158,723 gzip bytes and total 757,355 gzip bytes |
| `git diff --check` | Passed |
| `git diff --exit-code HEAD -- packages/protocol-adapter/src/commerce-bindings.ts .aiops docs/aiops .github/workflows/ci.yml` | No changes |

## Remaining limits

Real producer integration remains NOT_BOUND. No external send or economic effect is wired. Authoritative UNKNOWN resolution, reload persistence, retention duration, expiry and product policy remain UNDETERMINED. Local stub checks provide no live-gate or hosted CI result.

## Owner ruling

M2 + H1 — 준태님 ruling 2026-10-08 18:26 KST, relayed by KIX Commerce

The journey still stops at `accept_trade`. The desk bindings remain unchanged.
