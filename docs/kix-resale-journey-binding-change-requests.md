# Resale market change requests

Both adapter modes return a typed `NOT_BOUND` result for these reads. The controls display the reason in the selected language. The synthetic product catalogue and bid/ask simulator are page-load examples. The original request covered 13 rows. [Original PR body](kix-resale-journey-binding-pr-body.md#not_bound-list)

## NOT_BOUND list

| Screen need | Pinned query, if present | Missing interface or decision | User-visible reason | Decision owner |
| --- | --- | --- | --- | --- |
| Product search | — | Product identity, filter and paginated result shape | Product and Protocol decisions are pending. | KIX Product / Protocol |
| Product detail | — | Product-to-listing association and detail schema | Product and Protocol decisions are pending. | KIX Product / Protocol |
| Variant selector | — | Variant IDs and their relation to rights | Product and Protocol decisions are pending. | KIX Product / Protocol |
| Bid and ask quotes | — | Versioned quote sides, amounts, availability and expiry | Product and Protocol decisions are pending. | KIX Product / Protocol |
| Offers | — | Actor-scoped offer list, matching rules and pagination | Product and Protocol decisions are pending. | KIX Product / Protocol |
| Trade history | — | Visible trade rows, units, timestamps and pagination | Product and Protocol decisions are pending. | KIX Product / Protocol |
| Price series | — | Series definition, units and observation window | Product and Protocol decisions are pending. | KIX Product / Protocol |

Six completed Protocol-owned requests are recorded in the resale read pin evidence. Market matching and economic finality remain undetermined. [Resale read pin evidence](kix-pin-621f2e2-resale-read-apps-bind.md)
