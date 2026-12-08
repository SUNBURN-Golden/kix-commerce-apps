# Pin Protocol 621f2e2 and adopt the resale read transport

Program node `kix-pin-621f2e2-resale-read`. The pin consumes the merged Protocol PR #500 and adopts the `commerce-resale-read-transport-1` semantic manifest. The separate `commerce-fixture-8ba7f6c-1` adoption retains the original 28 qualified writes. Stub mode remains the default. [Evidence](https://github.com/SUNBURN-Golden/kix-commerce-apps/blob/agent/kixc-kix-pin-621f2e2-resale-read/docs/kix-pin-621f2e2-resale-read-apps-bind.md) · [Protocol PR #500](https://github.com/SUNBURN-Golden/kix-protocol/pull/500)

```text
kix-protocol SHA: 621f2e262ebb309e9c5534711a207007e3274aee
manifest sha256: a3fe9d4a96ee4d27881423f88de104aa77e44000c14890e75662e76f7d205bbe
```

Review round 1 restores pinned command-body validation in browser composers, rejects malformed Unicode before read dispatch, and preserves first-acceptance evidence across identical write dispatches.

Review round 2 makes the default Node resale reads connect directly to loopback even with environment proxying enabled. Stub recovery returns `UNKNOWN` when a different write reuses an operation ID, including accepted or refused writes from another fixture machine. Recovery still grants zero retry authority.

Review round 3 applies the pinned request schemas to the stub, applies the gate's shared 2,048-slot recovery identity limit, and rejects contradictory presentation match responses in the Node adapter.

Review round 4 rejects recovery cuts below the receipt's journal or clock bounds, requires the complete first transfer receipt for both selectors, and validates listing ownership against the phase before applying holder scope. Recovery still grants zero retry authority.

Review round 5 rejects an `ACCEPTED` reply through a cut observed before the tracked write in the same gate generation. Listing reads require payment and transfer references, the version advance, and consistent settlement facts before granting transferred-holder visibility.

Review round 6 preserves the original operation-ID receipt after an identical dispatch from a second adapter. The reviewed gate returns `UNKNOWN` through the five-entry cut for the historical sixth-entry transfer. Listing reads require a valid fixture payment reference in paid phases and a valid transfer ID before granting transferred-holder visibility.

Transfer recovery accepts covering watermarks from any same-source read. The extra-clock regression returns `UNKNOWN` at entry six and recovers the receipt at entry seven through both selectors. Each read sends one request and grants zero retry authority. Listing reads enforce the pinned listing phases and reject mock settlement commits before transfer. Presentation reads accept comparison versions above the JavaScript safe-integer limit when the number is representable.

## Known residual (KIX owner decision, 2026-12-04 09:52 KST, option 2)

KIX (protocol owner) confirms that the correlated reply from the reviewed direct loopback gate (default bind `127.0.0.1`, the same pinned gate `621f2e2`) is the coverage authority under the current wire contract. Genuine covering cuts are accepted on that basis. The single-request rule and zero retry authority are unchanged, and no workaround bypasses admission.

**KNOWN RESIDUAL:** a fresh reader does not independently detect a substituted, otherwise-consistent reply. This is local loopback only; PG, keys and mainnet remain mock. Without a receipt binding to the absolute journal position, the adapter cannot distinguish a six-entry pre-transfer cut from a covering cut for a seventh-entry transfer.

Local reproduction against the reviewed loopback gate at `621f2e262ebb309e9c5534711a207007e3274aee`, logical time `1000000`. A fresh adapter receives a substituted `ACCEPTED` reply carrying the genuine first receipt and the pre-transfer cut:

| Entry pair (cut / receipt) | Fresh reader | Reviewed gate, same selector |
| --- | --- | --- |
| 5 / 6 | `GATE_STATUS` (rejected) | `UNKNOWN` through five |
| 6 / 7 | `ACCEPTED` (known residual) | `UNKNOWN` through six |

First-receipt SHA-256 (canonical JSON): `cbdbff0662677b5175d7515b4a2f425effe4e638b032d595da7547c013280ae8`.

The live regression characterizes the 6 / 7 case for both selectors with one exchange and zero retry authority. It does not add an acceptance path; the reviewed gate remains the coverage authority.

Option 1 (binding the receipt to the absolute journal position) is deferred to a later KIX protocol revision with a new pin. It is out of scope for this PR and is not a blocker. `runtime_enabled` stays false, the web gzip cap stays `802884`, vendored sources stay byte-identical, and pin verification stays fail-closed.

## Bound reads (FIXTURE_ONLY)

Each route is a single `POST` to `http://127.0.0.1` with an explicit port and fixture `actor`. The gate is in memory.

| Screen need | Path | Other input | Observation |
| --- | --- | --- | --- |
| Open listings | `/x-kix-contract-only/read/list_open_listings` | Optional `limit`, `cursor`, `minimum_watermark` | `entries`, `next_cursor`, `truncated` |
| Listing detail | `/x-kix-contract-only/read/get_listing` | `listing_id`, optional `minimum_watermark` | Seller or transferred holder sees listing state. Historical `list-1` has `settlement_id: null` and `settlement_gate: UNBOUND`. |
| Current holder and version | `/x-kix-contract-only/read/get_right` | `right_id`, optional `minimum_watermark` | Current holder sees `right` and `ticket`. |
| Presentation after transfer | `/x-kix-contract-only/read/get_presentation` | `right_id`, `version`, `holder_role`, optional `minimum_watermark` | `right` and `presentation`, including `matches_current_right`. |
| Active settlement | `/x-kix-contract-only/read/get_settlement` | `listing_id`, optional `minimum_watermark` | Authorized binding view. A null binding yields `404 NOT_FOUND`. The qualified `listing-A` binding yields `settle-resale`. |
| Uncertain operation | `/x-kix-contract-only/read/get_operation_recovery` | `operation_id` or `trace_id`, `subject` with `action`, `field`, `id`, then `request_cut: true` or `through` | `CUT_AVAILABLE`, `ACCEPTED`, `UNKNOWN`, or HTTP 503 `CORE_BUSY`. Retry authority is zero. |

A recovery read uses the original actor, operation ID or write trace, and subject. The caller can use any covering same-source read watermark or explicitly request a source cut. A correlated `ACCEPTED` carries the first receipt as fixture evidence. The gate fences conflicting identity reuse and checks the absolute receipt position. The adapter checks receipt consistency and correlates locally tracked traces. The journey keeps its write fence and existing facts. Listed, payment observed, accepted/transferred, and settled remain separately observed facts. The SDK catalogue also contains local-call point queries. They retain their own envelopes and view types.

## Still NOT_BOUND

Both modes return the typed refusal with the reason “Product and Protocol decisions are pending.” These results send zero requests. The synthetic product catalogue and bid/ask simulator remain page-local. [Change requests](https://github.com/SUNBURN-Golden/kix-commerce-apps/blob/agent/kixc-kix-pin-621f2e2-resale-read/docs/kix-resale-journey-binding-change-requests.md)

| Screen need | Pending definition | Owner |
| --- | --- | --- |
| Product search | Identity, filters and pagination | KIX Product / Protocol |
| Product detail | Product-to-listing association and detail schema | KIX Product / Protocol |
| Variant/options | Variant identity and relation to rights | KIX Product / Protocol |
| Bid/ask quotes | Sides, availability, amounts and expiration | KIX Product / Protocol |
| Offers | Scope and pagination | KIX Product / Protocol |
| Trade history | Visibility, units and pagination | KIX Product / Protocol |
| Market price series | Units and observation window | KIX Product / Protocol |

## Verification

The published head `7813251a55cca126b849d5a37d2bc6a1221cca6d` passed all 12 jobs, including the required stub and reviewed-gate jobs. The reviewed-gate job checked out the pinned Protocol SHA above and ran with `KIX_REQUIRE_GATE=1`. [Commerce apps CI run 47054181261](https://github.com/SUNBURN-Golden/kix-commerce-apps/actions/runs/47054181261)

Run [47063572409](https://github.com/SUNBURN-Golden/kix-commerce-apps/actions/runs/47063572409) at `4527bd5` did not complete: the import-cycle job was cancelled during `npm ci`, so `cycle-check` was skipped. The local equivalents, `npm ci` and `npm run cycle-check`, pass. Publication of the delivery head re-runs all required jobs, including the import-cycle check.

## Gate records

- [Wave 6 gate record](https://github.com/BeautifulMind-JT/kix-protocol/issues/56#issuecomment-5868307343)
- Wave 7 gate and roadmap in Protocol `docs/decisions/PROGRAM_ROADMAP_20260930.md` §2 R-7.

## Vendored file checksums

Paths are relative to `packages/protocol-adapter/vendor/`. The 42 `PIN_FACTS` entries match the pinned checkout and the vendored copies. The remaining producer bytes match the same checkout. The declaration projections and consumer provenance ledgers are marked Commerce-derived.

| Vendored file | SHA-256 | Evidence |
| --- | --- | --- |
| `commerce-journey/docs/contracts/openapi/fsm-command-contract.json` | `2732173bd7a4fe71cfea4201f53261aaae59b0fe5416f64fe0a4e216ecd73f5f` | PIN_FACTS |
| `commerce-journey/docs/decisions/COMMERCE_RESALE_READ_TRANSPORT.md` | `9080f1be29aabf0cdaae693fe3e9701ed9a90be60907fc565abe11627dbcb22e` | PIN_FACTS |
| `commerce-journey/docs/status/COMMERCE_FIXTURE_TUPLE_CONFORMANCE_V1.json` | `daf936e65421d8f35fec42afff622eeb2dfcc246f474ffd36059aa2f7b128678` | PIN_FACTS |
| `commerce-journey/docs/status/COMMERCE_FIXTURE_TUPLE_CONFORMANCE_V1.md` | `fdfea636d77e1a8304a9ad5b65b0737ff3b2953865b800b1b9c24cd34f3f1a3d` | PIN_FACTS |
| `commerce-journey/docs/status/COMMERCE_RESALE_READ_TRANSPORT.md` | `8fa6184df04aad6c26020e791b0e824d0ac1ae3b403169918be79c9e9222947c` | PIN_FACTS |
| `commerce-journey/provenance.json` | `7aa2a31da44ba83de13913f30a5bff1b09c0059a4b95af21a8e3a28d0c01d1a0` | Commerce-derived |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_console_consume.txt` | `b1595fd8fd5684c9baba4d8b6b47c7dd5f54b8815bdd617027d0cfe19768e401` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_console_decline.txt` | `a34b383c8e7f339aa33e47e77efadf0290f220f6a843010d2fb6dc865f4e4cd3` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_console_recorded.txt` | `f0cc270c9188e1ad6ae42777fa02f76376a25e723f880c0d11d387455ff9a723` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_reconcile.jsonl` | `760bca03a0b0b6bcbc226872fde31493f1f649c1672ea20a027b633d8c125121` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_request_inputs.jsonl` | `2182a51223259704b4c9ad8bf83798ee87fc1f2d2e9ccaedb58e634db082ab29` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_request_inputs_session.json` | `85cbc718591bbb51d7b97061ce2f924b5e36efb51c4cd2a2eb103a8f59fe95a5` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_requests.jsonl` | `cf6b18290f661aec8b7f428cb92fb128b3d2f63ec389187752998b9c847bc5b3` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/admission_session.json` | `104ab327a714517aa02db9bc6edf00d327fac0060610cf110309e46c3e2afc61` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_boundaries.jsonl` | `02737d6dd3841c3b1e05e96c1e12f660d84689f27cb37aa12494bae20a63e3fa` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_calculated_boundaries.jsonl` | `d1c73dd3d0bc8aa799382eba695a70a9e9bbcd24ea77c3cff3ae8faa7d73d18c` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_calculated_confirm.jsonl` | `cd82cd253767fac5e645a46577376e7f20ab250628dc19d6ea9da550e3fcae33` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_calculation_inputs_boundaries.jsonl` | `4db31fd81b31aabc4dd1f997b0e3aa0f6691388e4e5d587d4814cf40b8b6c3c0` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_calculation_inputs_confirm.jsonl` | `e86b6a069bfafd095a9d6b55519874f493be204cb1c698b4d2061bea9fbe70f6` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_cancel.jsonl` | `e0cebd093fe9d1e0ae335a20aa3f6154031270f152313e6701dc22c0cc50c33f` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_confirm.jsonl` | `6d03704331c1b71de24472e91de973c55613dc8390b18dc68231d660206a031a` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_console_confirm.txt` | `5df5fe72eef1c7edc5467b6d655aa812c9f283b72adc21c0323b054f5ee5cea7` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_console_quote.json` | `9e7234b70c917dd30aaf1478761f29751e1d8394f231bbcd1b467d6027b0b5d7` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_console_source_calculated.txt` | `d79bd42eb8226d634f95cdb44958f08b5b6673f27a7c2f4bb73b646fc77e1972` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_console_source_recorded.txt` | `f092184a8a14083a7d6f48b46779f091637fbcb18b8976bcbf471ea1cd4c3409` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_quote_preview_boundaries.jsonl` | `538e1f4683f18a188ba0ace61c6d7ccc60a5b9809254407712f1f46811d62ebd` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_quote_preview_confirm.jsonl` | `383af614900a4fa99a3bf78f5e5da8588dc68594550620f5f4d0a2c6021672da` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_quotes.json` | `2e85fe889f5543d9151246be4bed71a4299598ccc96a9838787ea9a3a74b0c20` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_reconcile.jsonl` | `6651d47789e906f884a0a4d4d47689baa4971a5d90d5eb04cdca4bb86bcfac07` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_recorded_boundaries.jsonl` | `209e9057c2783e0565344b898ffe51ec9f6516740c8f39cae6847e4ae5a504b1` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/booking_recorded_confirm.jsonl` | `112e7f0a594cce41a12594c6ba77ac146454bd0dca3a35b5f0dfe7d8a1028134` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/calculated_booking_quotes.json` | `3130ae6b00cce1d2cb379432b68516852c289a8c781d26b2e7e4441c6546573c` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bad_legs.json` | `5b329e1c98d0ccb3e477eababe6e30765a10d507e5f747b7020e48e7060d8b23` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_boundaries.txt` | `cd3077f57c693134aa6f1616f4badd3fd90b269a05951e1ed9b406b2fe39eae0` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bundle_boundaries.txt` | `79156d698a564489667ada2187e5ea9dee5b8509511a5741561865fae409d8e7` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bundle_decline.txt` | `0df54c9b095ffc8a57c876e4853cc8b1673d5d98ad3c1f6dbadffc5898e446e2` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bundle_free.txt` | `9fe7aef9f8ae6ec6ca3497516869838a510da8c775e01e6daabc0b32adfe62dd` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bundle_journey.txt` | `f9d779173d8b59f6201fd65d074540071945f9912cfc35669f38130b8e99b352` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bundle_precision.txt` | `d91273cbf5a20cbbf50f324548d75a79d562c652b4a83aa4893c4f8a3efad959` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_bundle_replacement.txt` | `27ab4c5b86833bd9a8bc4118b452998f5d78166c8bc83cb32169d1e8f3fa5274` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decimal_boundaries.txt` | `651c0cd733b4a77ddf3c1b01f4a55587b6b30a9f60a18aa502f9b0cba0836972` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decimal_decline.txt` | `760e8476f3ce1d385a6bd9e5c703b2824268b860d9339d38bf76e1c7b7fc680a` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decimal_free.txt` | `a6156762fe65feee359b8a9d227c987c4fbd22f05fdc48fc8e8a95af72ac591d` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decimal_journey.txt` | `53a0fe614de646cfd82568d1555a19443a5e3ba931fbb98070171284c077ea51` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decimal_precision.txt` | `f70c74cf54077313c8e47de2e6484d8ed431ecf6a54ddbd9b3fcb27b9168e2bd` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decimal_replacement.txt` | `159c03a9218bfec4d5f79b0032672046b2bad56e27dd34fc17294b9b98fd2877` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_decline.txt` | `e0797a5b2706d24d7314c96dbeec736b267a5a3b437f557cadfcda8af56fb675` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_edit_boundaries.txt` | `ee7544f869077f318a1b63f91d21d4c06e923b13de2892eed0809c91b1cd59e0` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_edit_journey.txt` | `0a179183079d3aab99bd4c7f4060a8d51327996d723274d47e91c469596163af` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_edit_precision.txt` | `480107a46d462aafce4d6858a5645704293df40beeffbd85f854329961852edf` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_edit_replacement.txt` | `a4fb745d9df51a01544197e1d544ff94deca494097c092cd6b149fcd221a97cf` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_free.txt` | `df5d53391003389b643cf38ab4148e7fbc5b792de7daf7511d2eda3e4c04d7cc` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_free_legs.json` | `37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_free_quote.json` | `98524e89ccf25d9714a01397830d1d4232f74067231d5b7db46262f6bd3b20b1` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_guided_boundaries.txt` | `f80563daa1ad4d0a88649bb2634b7baa10ee01ab6d7bab2bd179bdc410ca3be4` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_guided_decline.txt` | `73677e85a0fcae583171f73038a38c06593e5e065cc7fd8c1b2dee949b5ad02b` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_guided_free.txt` | `4d63c23265f6df4273e955bff16422c40d981d7f3cfaf1eff40199bae1f3c01f` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_guided_journey.txt` | `4da3806939f2f701372c7ee947e91c1257c7b91b745d768f8d520d8e18500afe` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_guided_precision.txt` | `b5552a3bbc4e4e3ffed56ffee545371ab8bde4a9ec43d9748f5ab51442016561` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_guided_replacement.txt` | `7e8ee5eef12cffe177b1c3632a2c656ee3666e962a860d303f70daa078eb52ff` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_journey.txt` | `d3064d287891e7a8b684522f9a253d23d2e8d06fa7ddb4fef3239f2ce5f17ebb` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_legs.json` | `cbd97679f5ad197a9b7fe78bba7ebb69a6aebb934559c36dec75f6d3c9153235` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_picker_boundaries.txt` | `0358fe2e98b2eb55c3133f9bdbc4081d3c5aeb59b496bc9a9bc452c9ba368a12` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_picker_decline.txt` | `734bce4a0c58f9dc7c5358e7cc71bbd772fd25ce9dc642668173ebdb893cbf0d` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_picker_free.txt` | `d78d50c0b5ebf39b0048aadd41a349532853ef05bf01f9f1cea43d8b3adf5cbf` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_picker_journey.txt` | `6fad12f1271ca2bf3a61e62a1b9ad177c0f871363180d6af523360372f4569fd` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_picker_precision.txt` | `560a9115167e9b09c9e8651f32c139fab4913e7a18488af9c77f0e3ea58d3b04` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_picker_replacement.txt` | `6f880ac0ca5f66c7eed4effa9c6a9bcd328f7c6d95575a9444788b278a575d7d` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_precision.txt` | `2e3c236c411fc9769f705e15fec4bc091679f685769086d952a4f2fae20a2a84` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_precision_legs.json` | `87f0cec18d94e7947fb76919adcc685bcdbed87214125eeebbd397804e5da1fe` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_precision_quote.json` | `55c54a10022291716fe53d4c2cc178f7670cdcea50d3500333f5c8c072a7eb7e` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_quote.json` | `f1c0a3097561cf4488f3a80d2cf8cb7a07c9114f656b27207cc2592e1445e8d6` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_replacement.txt` | `599acf4119dc127a220746b885a6e631337385cd8a9c7b58c14a62dbd6ab8adc` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_structure_boundaries.txt` | `05e3389c7350e7390c7ec89d55e68b9e0c24c9cb82ca50df6559af5c6624562b` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_structure_decline.txt` | `e1b5d9006e9959d4e6a2c8c37770311dd54c03c5bd16f21bc9d403e02ba7a6a3` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_structure_free.txt` | `f67f5272103bc33e510513d86980da031d3d2141a8d67b8d27f6dd6521186b58` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_structure_journey.txt` | `64d2b3b33cb3471504b0a14121e33c596dcd243b063e782beb46773326b33388` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_structure_precision.txt` | `c3e7ee83e59a547549fec306013eb39e0be460f06fef4c2e8d61410aa2b2fec4` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_console_structure_replacement.txt` | `c73e719fc2efcff140a87c5e8a4a8778c09c822469f8283da233b09018bcd0d9` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_journey_conformance_v1.json` | `f9555d84790b91eafe74c71453a2dbd301fae43566a5f0a3a47e19059151e9cc` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/commerce_journey_receipts_v1.json` | `6819d46a7b86e1a16bae83be90666560bb45aa66d3d6f0d5e050e03e7a952998` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_console_cancel.txt` | `2bf03f0104cfbdd374c3087d2363470a1544c8588533e5b71ad9de55c8ddf029` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_console_recorded.txt` | `1957a19cc9a51580b40858697b97a92156ee790d54bbe26edd62a004f0f9f1b1` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_console_transfer.txt` | `c0c5e4528fd364734222dc1da30617a9992e55c0f4361c83c07d37ac44448a2f` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_payment_held.jsonl` | `8cfdfa4e6a454ca06c1b8bd202646fbaeb248907d812847c9282f69005420ea9` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_payment_listed.jsonl` | `62160eec50cb3e6cfbbcd80c9b2985e00a255e6412e1f7f779416e9347f95c79` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_payment_session.json` | `d81de01fd30b4445ff684e27e6b416be70c2733e5036758c840018467632f39e` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_reconcile.jsonl` | `433c6040917cb264877ea46c420319fe5692269a80ec2b26040633a1a5991eba` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_request_inputs.jsonl` | `c29939467a6ee3a2e4c451793e65947fa6213850a71785cf73607a8f786f5f4a` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_request_inputs_session.json` | `9d936e89037d1ffd2843510225193e19ae392188ae330a95a4f64b472261f2a8` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_requests.jsonl` | `803f4e67fd902a0a2f167394536c0fe23dbebb4bde02748270a5658af7764250` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/resale_session.json` | `19ef6778917b1c3da20fdbd5dc03b9c7b7173d45e2ab1c0d2df65175f148000f` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_exceptions.txt` | `52dec44cb4179442aa736f532efebaa6deda230e639364396f8bded4aff6c3b5` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_guided_booking.txt` | `86bd776c08734e64659598c6b682e6e4f4d105c9a4aeb91342a8063a1ec0df95` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_guided_resale.txt` | `cea59f18f59b466007011c5b1205d0b031f418419c9b16b01676f7a75e14628c` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_journey.txt` | `e6517df11c90f9eb69458a4e0e4d817e2af733d58e2dcc29efd90fe7aecc1e38` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_reconcile.txt` | `623d51f124bc220e3af2c01c7be560b156060ecbb2ec5082ceba1f8a54bd3800` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_start_booking.txt` | `5811fbb9f6f2901f71fa461face66c7f78a00b77ac9bdfc7c98c4aeb2373e410` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/settlement_console_start_resale.txt` | `cfaf411a38070a9873ae4c7e62a567ee0acad5de3a24df3fd1f29926506eacb4` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_fulfillment.txt` | `8acf231972581044b0379c7b406c06506f0291a89c5836d8196e27fdf7339267` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_fulfillment_boundaries.txt` | `e8b6065dfd72a2168238c1d14ca3c0d3feba86f2e3424b40622f7d8fb140b7a0` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_fulfillment_consume.txt` | `ed2b3db416cb2086c97eedfea52a14c870bc3e01e7eefed0dfbbb85cf8d456ce` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_journey.txt` | `b670c187dc53a31d8d39898f388c6bb21376d86cacf1cd21d973a6ddb0454a8a` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_payment_inputs_held.txt` | `910b306ad04c9401b88811b03a30b1aa0780ce1dccfef60783cd28b7ea570148` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_payment_inputs_listed.txt` | `0a45d93f7a5c2115b190ad4e152f1c24de65c4609e09ce8b0d58185f1cb24718` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_reconcile.txt` | `8ac412d0d01547d29b41ab56db89559407d5809083d9529a547f41de0bbd2f29` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_recorded.txt` | `96afb6dcaf8ac0279276ce6bee6af4d19ebe05bb694cc24cc949634560505472` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_source_calculated.txt` | `bde0544da36068754d8fb694a4ee4f37169448985c5b3ede46dfc213d0443db7` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/shared_ticket_console_source_recorded.txt` | `47723fdce154c692472bd81a4ff71c3cc6ee9bf2f642732d0e3dcc10239837ea` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_admission.jsonl` | `c257fc60afff9e98db947d55febedd71398de69615ae2930217cceb8c2140355` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_admission_inputs.jsonl` | `5128a24556520a6a36d1abfa8fc034be0c2e9317fc52395fea382c2837e401fb` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_admission_inputs_session.json` | `7f46cf7782b3eda97055caadb3bfded873c50ca72b02ab659fc300e9fd330189` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_booking.jsonl` | `3558c7f7c5cca5a04b668db76cb59a27cced1258ea3a1b3b50451461925b9928` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_booking_admission.jsonl` | `1e5c5d527a951e888fc4e02136497cf69d959166e56c710b1915cf8064c72467` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_booking_quotes.json` | `6ec6cf20a92d8bca186649c3e84c1314c6598072fcedafce84cc92387bbf778e` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_calculated_boundaries.jsonl` | `85d1739900f2782c0701e14d4d7afa9020b3f17dba3566fc06da891ea769fd9e` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_calculated_confirm.jsonl` | `19afb0fd612dbfc79477ac65cf11a8ed6f67ae7610e9dfc238bd926a6551665d` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_calculation_inputs_boundaries.jsonl` | `a4eed21d25e02185d07b1e98ac46c237237a9d118e7f183730eda8134c727071` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_calculation_inputs_confirm.jsonl` | `7b4180aa321f957bd9f34bce52c206bd3adac57a31a5e1fc3bc70d14c48d7f89` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_cancel.jsonl` | `b87d2f8e3024007694aa7c5d123a4b14df6d02d27306efde7140967cf12019b7` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_fulfillment.jsonl` | `f9c57f17f4a6addccccb5b250fc49d24ad393ad83f1907c2bebb5172047482d1` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_fulfillment_session.json` | `a1a7090de23899a1de6c21c3a8d946e50e07b56e7ffeaf46174dee8195424478` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_issued_handoff.jsonl` | `ae58a9bfd3b58d89e8a39a2a365e19d44a0c1d5a58fb72ad73fe657674636b27` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_issued_handoff_boundaries.jsonl` | `31cf7f6d06044deccea26ab74f7ce84b23738cba9b715aa953d9d4ab129271fa` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_payment_held.jsonl` | `f1b10b86fd0c9c6a43ab34fede768ace038d8bd2b923dfa7a720fcf9a00573b3` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_payment_listed.jsonl` | `819b798d8249b7f08fb56c5377347f7c1e567c1795fc6306c666818710116766` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_payment_session.json` | `a2d63412b2481d80250e092b1ff5a4ede6a102d3620bf81e4e6f845131f8793e` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_quote_preview_boundaries.jsonl` | `d5082308b23125ff45ec1c6f91c468d2c49d177ae70f2a0c65ead281cd93f5aa` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_quote_preview_confirm.jsonl` | `3682db34b7c2bc9c01861803997fd530bff679fca886037a63e523dc9de2cafb` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_reconcile.jsonl` | `6e00141cc83da28350c2b2ab91aaa917b5ecc657ba160dc9c8e4c9d85b027614` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_recorded_boundaries.jsonl` | `7ee83211e2b6eea2062f08a231bae984dd0734c80a80a88d1895568b08db70ba` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_recorded_confirm.jsonl` | `d0a6548558882fe54058e9303657a99ce7953b6aad9c8b3d9ce0b294fe8e2691` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_refund_full.jsonl` | `5a9342874984cb7f626d73dd96004e6a9cc7be5c9851d9b0fb183656824133b1` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_refund_partial.jsonl` | `89c5eaaad2f87bb680285a1410eab367e3a26bbc1e66c54b36174e2d32e93a15` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_refund_replay.jsonl` | `b19089648a737c9534b208a29f680696ba2def41d0b2967985da99f672efe377` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_refund_session.json` | `aafa94b91b05e875fb26c24b880380a0bb58eb1ea2e981c874d9397c207b5c54` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_request_inputs.jsonl` | `ba5e2a3c6f1063fab7e5e8cc33d90da36cd5d39512d50cb152a2e05597568d8f` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_request_inputs_session.json` | `a0dc6f090b3869a308e8a7b1134e42f7efb1dca5a3ac409b10902fd511671ea6` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_session.json` | `622e597a1497d9ae8ccfa5d3cbcb4905e380300ebaa529cb91848ae23525e61c` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_booking.jsonl` | `ebf350ca6523225df98889d538c094763eea685b0a5f58dca79b98135a51ac73` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_exceptions.jsonl` | `47f0db3b042db8c308fe5f479a64e39fffe33c095625a58a870f87f90934cb37` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_exceptions_session.json` | `bd1cbe9431615554688c8bf0fcc90f57145af8a9ac308c7fb1341e6512dd99f1` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_fact_inputs_boundaries.jsonl` | `c52127ee6d5df123d397145256ad78a3a325ea184093b27a43d7c770beb37061` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_fact_inputs_journey.jsonl` | `f61f4ecced60f77733424d82d9f0bef86ae6f61830b9c6b35a9d3c5b3e5fb99b` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_fact_inputs_session.json` | `1f3c259c4742bfd406a9b8b7377a4c3cf3d619d9649eb8ddec4becda4e515bdb` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_inputs_booking.jsonl` | `c47e752b2439b78364fb24a4c8daf1454ec4e4ab2ac816a67285cab8e027529e` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_inputs_boundaries.jsonl` | `74a6e698ef7d0332f18bc95653c928f85ceac1ce0956c71873c0c089acd3d313` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_inputs_resale.jsonl` | `d13685081e52ffb7b381d068c554a58e2943add429e63dbc603e3633afafb9b6` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_inputs_session.json` | `982c312ee2f0eb2a95f527a1b6417da455cfbd95f7c465600cc48a2d370bb5ba` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_reconciliation.jsonl` | `9af4cd0e072eb7b786ae9d8c6f3b15c1106151dff07d6becd011389f87135253` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_resale.jsonl` | `e661a858d365ae146e042c839560cbb790407d9e155cc0afbe87ebf4b18fbbb5` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_settlement_session.json` | `717313f8f8cc6ac81b3427a0962007c156544d798a16d1ca81aca2a1b2163380` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_statement_boundaries.jsonl` | `d03f98d0e0b3473a8de86c40b4c98d9bab4b2e3b3d912047ddb34bc88e09787f` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_statement_distribution.jsonl` | `50154407c58428d867a12e332b2a48d53a95d7c777831c8f1725479a26119f37` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_statement_session.json` | `532f5caffbb6c825310d44f37a5e5ef7dae5b2ae2c5ba329f6c830a34f383952` | Pinned producer tree |
| `commerce-journey/reference/booking_resale_admission/fixtures/ticket_operations_transfer.jsonl` | `2a8d71478457fb1f260d591b97cf212d65fde1055c51d5d4f8101c4c9cd1cd9d` | Pinned producer tree |
| `commerce-journey/reference/read_model/vectors/admission.json` | `bd81537377ad4c7fec1ac6948e7f212cbc29176f8c39841620917060fa48aa7e` | PIN_FACTS |
| `commerce-journey/reference/read_model/vectors/credit.json` | `687b88f1659bff54075aa44a95b04ee1f77324da136049e481f47a3fdf2bf802` | PIN_FACTS |
| `commerce-journey/reference/read_model/vectors/manifest.json` | `cd774bab433d87b130cf49c8f59feb9b94ad96eca22d41ebf42c8f9dd8309b9b` | PIN_FACTS |
| `commerce-journey/reference/read_model/vectors/resale-read-transport.json` | `578a7b55953488c1994de9db5bab9895cd4559d6cedcaae1236b7085e0d54df3` | PIN_FACTS |
| `commerce-journey/reference/read_model/vectors/resale.json` | `6cbd01c2c15a2d4cf094974d5465fb0250e3b7db7a02326087f17128e55df3c2` | PIN_FACTS |
| `commerce-journey/reference/read_model/vectors/reservation.json` | `d73dca6bf7031a7798d08cadce25967583b1ea02ca0587eb5c2af79dbf221d39` | PIN_FACTS |
| `commerce-journey/reference/read_model/vectors/settlement.json` | `c7d58b0415f3bc3e711cd1e3950e9a1a08c6cc00d5b2349f0617ed459e184d4f` | PIN_FACTS |
| `commerce-journey/reference/v0.3-rc1/protocol_contract.json` | `ed827de1a8bfe7c48612473965793dcaab65137e575f862761fd160f77ae4c1e` | PIN_FACTS |
| `commerce-journey/toolchains.json` | `f4a37d32d50340db6caf8a1f914b1cceb344d410d6c7a5a6299552bd9764e3b5` | Pinned producer tree |
| `kix-protocol.contract-only.openapi.json` | `768aabd8e756d789a20d7b2fb65c20076017eadc8e8dfafe0b9d13ef7ae7f77d` | PIN_FACTS |
| `kix-protocol.integration-gate.openapi.json` | `47bd95d249019adfe6cd04ccb52fd751e3279e5fa0fff658f1b8fd1bb66e3dbc` | PIN_FACTS |
| `kix-sdk-0/README.md` | `d6437c7060aa92348bb869ded873526db5ad9d20c4e4212947dad9d715c0f5a6` | Pinned producer tree |
| `kix-sdk-0/compat/inputs/integration-gate.read-model-reference-1.openapi.json` | `773abae8a27666e9c16467826a9bc4de3e42f8c9256ae4edc908dcfa774ffaa5` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.bootstrap-1.json` | `1cce4ee5a9aa64ef40825c0e6dedf920050e594cf20ea0aaf087ecbde46f0cca` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.bootstrap-1.json.sha256` | `fd568b8117a010d1e259323af6f788efe97d497ec8e15406d99d53cddc389d89` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.bootstrap-2.json` | `eec1750532d319ea06d8ae61bafa77316067088a84a9b70d20a1f6966dfba1e0` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.bootstrap-2.json.sha256` | `bb4903cb817829f9513b47fc1f60498744ed93355ae8b61511a15a31aa99c8c3` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.commerce-fixture-8ba7f6c-1.json` | `76ea72c6249ec0f90cb426dfbb8efda8308610f79c4f0ac6ff0a2445cab59a4f` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.commerce-fixture-8ba7f6c-1.json.sha256` | `977e754047c454912defcc84b3343b2812320c7a49a1bd00ce60486fb3906f91` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.commerce-resale-read-transport-1.json` | `a3fe9d4a96ee4d27881423f88de104aa77e44000c14890e75662e76f7d205bbe` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.commerce-resale-read-transport-1.json.sha256` | `bffb0c05918c9cf78f289d61fa3aa97f9ef9f4a8b8e8e903438a0437548257c8` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.read-model-reference-1.json` | `3b4b8dafb0c9339f4a4e82866b1fb79d55fa61d4e73b0f9923a0e13aef6b2da8` | PIN_FACTS |
| `kix-sdk-0/compat/manifests/manifest.read-model-reference-1.json.sha256` | `05f987a9a1351ddea9cf76d94e40c0fac580208813baabef7c6cecc31bedd3d4` | PIN_FACTS |
| `kix-sdk-0/compat/profiles/bootstrap-1.profile.json` | `4c92cf6d905f83fb3f5cd52e166dbadf057451ae46441fce1f91baaaa4367d34` | PIN_FACTS |
| `kix-sdk-0/compat/profiles/bootstrap-2.profile.json` | `c356b923997cefc132e63e73a179d5922dd7cb2124b9e9b399c662cd49803b73` | PIN_FACTS |
| `kix-sdk-0/compat/profiles/commerce-fixture-8ba7f6c-1.profile.json` | `240bc0b2f200ca3256b8fdb6a3eab0c2fa1f4e1b6e51cc9a4e663e155750ef0d` | PIN_FACTS |
| `kix-sdk-0/compat/profiles/commerce-resale-read-transport-1.profile.json` | `cef261993fa1371a74d12afb9266bc179839f9cb0eb3201b86a3846f0ceb1517` | PIN_FACTS |
| `kix-sdk-0/compat/profiles/read-model-reference-1.profile.json` | `a80f14f0a1ad12ca4c282f2ecf3f81822c567dd936ec20734e0733b3d5e82f00` | PIN_FACTS |
| `kix-sdk-0/compat/verify_compat.mjs` | `54f6edb9142f3abc0b4eb994e81bbc53e56049d20c7795e175dcad85a9876ed6` | PIN_FACTS |
| `kix-sdk-0/conformance/conformance.test.mjs` | `44688abc4d616035396b41564a8e49c5cd05ad95bc91493ecf6139190e121b98` | Pinned producer tree |
| `kix-sdk-0/conformance/fixtures/bootstrap-2-inputs.json.gz` | `560dc0a602411686afe81280f7b0843a3585d8deb9ffda48ebc76e56358687db` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/canonical-encoding.vectors.json` | `3446c13847bb153df06c1d5d3b7f09cd3b1648ac10bb0cc76d7b65c7014e99c2` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/commerce-distribution-order.vectors.json` | `31fa7ace67c5e059b3263efe27e85cbe8dd05d88b732b00334a319eaaa4d6f5d` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/commerce-fixture-tuple.vectors.json` | `c9fbeee6a04da371dd054a325c9435a401b9694a1619ac9939de38f257495e22` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/commerce-nullable-fields.vectors.json` | `0ed31800be85c9769c16497162b7b9d259861beaff21f41d756d67eb574cdc75` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/commerce-readiness-refusals.vectors.json` | `eb7bf1b0b4bc7e774c57d5c96c6c76964a9a28fd9c411ebf7a847d0c8a777985` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/manifest-verifier-negative.vectors.json` | `c5157d96aea3219ec15f443272ded849298b39aff915dc0d96eda51f03deed4f` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/mixed-input.vectors.json` | `9e2441ddefc22a2f8c7be230436620908b735b128b9445b7a5a916e4d86a2e19` | PIN_FACTS |
| `kix-sdk-0/conformance/vectors/producer-grant-selection.vectors.json` | `28dbb37f77aa8fef26a401721028e02849b32c0544fed2077f026cb953ac2ff7` | PIN_FACTS |
| `kix-sdk-0/generate/generate_client.mjs` | `227fe42fd039db31a730d975abdfeb509211083464a2e91c92eca50c1e601690` | Pinned producer tree |
| `kix-sdk-0/generate/generate_manifest.mjs` | `82c33b9642e6751d716b54494ec4c792bcd0db00ef6f13d0226e70f54cab4df9` | Pinned producer tree |
| `kix-sdk-0/generate/generate_resale_read_manifest.mjs` | `3ba551ad9faf32573fd3fa91116adfff842d895f4e266b31a9f2886d6bb6ba30` | Pinned producer tree |
| `kix-sdk-0/generated/catalogue.ts` | `65cef827fa82b137e46b66f4302f2673f512ec26484910cf5de9d9f65f387b9a` | Pinned producer tree |
| `kix-sdk-0/package.json` | `9a16d98e24cdf391961a517e7d7e1e79773549798746814561f41083c61207fe` | Pinned producer tree |
| `kix-sdk-0/producer-provenance.json` | `746b2eaf78c3dde6091f4053ee03c6227fd76776f773c850a1c320673e5b6499` | Commerce-derived |
| `kix-sdk-0/sdk-pin.json` | `c82b38e2c3f783272de60eba8401eefd8687bffd57394deaf3639a5ba7511a6a` | PIN_FACTS |
| `kix-sdk-0/src/client.ts` | `0f3650dc84bd34c74bb9a48fe9e6523c0b51665bdbcbd1313e7f94b5a3a4715e` | Pinned producer tree |
| `kix-sdk-0/src/jsonschema.ts` | `bfb69963dd275f80f870125fb312a0214dd473bb6df5b67543b0d7f0267f6afd` | Pinned producer tree |
| `kix-sdk-0/src/manifest.ts` | `18dc1693e58ad98766495faebe4d2e1ca5e23df92b9864b64ef497336ce1f557` | Pinned producer tree |
| `kix-sdk-0/types/catalogue.d.ts` | `21927ad8454cc33084130875aeb79a7e7534251d971c75852f8d301a7e6d68b2` | Commerce-derived |
| `kix-sdk-0/types/client.d.ts` | `c50c3449bb8d2f8af623f5503b8856e0161cdf1a1684258e55215d4fb242c5bf` | Commerce-derived |
| `kix-sdk-0/types/jsonschema.d.ts` | `a75cf41ea1189e5265cea96b09bba09018be9a7542e0fbb1173a56a5f7495ea9` | Commerce-derived |
